// lib/actions/permissions/actions.ts
"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth/roles";
import { listGrantHistory, listGrants, setGrant, type GrantHistoryRow } from "@/lib/auth/grants";
import { isOffered } from "@/lib/auth/permission-labels";
import { isAuditUiEnabled } from "@/lib/audit/flag";
import { delegablePermissionsFor, isDelegationEnabled, type DelegablePermission } from "@/lib/auth/permissions";
import type { Actor } from "@/lib/auth/accounts";
import { adminNavGroups, OWNER_PAGES, staffNavGroups, type NavGroup } from "@/lib/owner/pages";

// Who gets which extra permissions (plan phase 1b). Two screens, two sets of actions: the restaurant owner for their own
// restaurant's roles, the super admin for the platform admins. Each is guarded by its own permission, which is never
// grantable, so a restaurant admin or a platform admin can neither read nor change anything here. The rule for what may
// be granted to whom, and the audit row, are in lib/auth/grants.ts; these actions authenticate and translate.

export interface RoleGrantRow {
  role: string;
  /** What this role may be given, in the registry's order, with whether it has it now. */
  permissions: Array<{ permission: DelegablePermission; granted: boolean }>;
  /** The pages this role sees in its menu with what it has been given now (restaurant roles only). */
  pages?: string[];
}

/** The page names in a sidebar, in order, as the role would see them (the Guide is left out: everyone has it). */
const titlesOf = (groups: NavGroup[]) => groups.flatMap((g) => g.items.filter((item) => item !== "guide").map((item) => OWNER_PAGES[item].title));

function pagesFor(role: string, granted: readonly string[], activityEnabled: boolean): string[] | undefined {
  if (role === "restaurant-admin") return titlesOf(adminNavGroups(granted, activityEnabled));
  if (role === "waiter") return titlesOf(staffNavGroups(granted));
  return undefined;
}

export type GrantsResult =
  | { success: true; enabled: boolean; roles: RoleGrantRow[]; history: GrantHistoryRow[] }
  | { success: false; error: string };

const RESTAURANT_ROLES = ["restaurant-admin", "waiter", "kitchen", "bar"] as const;
const PLATFORM_ROLES = ["platform-admin"] as const;

async function read(actor: Actor, roles: readonly string[]): Promise<GrantsResult> {
  try {
    if (!isDelegationEnabled()) return { success: true, enabled: false, roles: [], history: [] };
    const [grants, history] = await Promise.all([listGrants(actor), listGrantHistory(actor)]);
    return {
      success: true,
      enabled: true,
      // Only roles with something to grant, and only what a screen offers.
      roles: roles
        .map((role) => ({
          role,
          permissions: delegablePermissionsFor(role)
            .filter((p) => isOffered(p, isAuditUiEnabled()))
            .map((permission) => ({ permission, granted: (grants[role] ?? []).includes(permission) })),
          pages: pagesFor(role, grants[role] ?? [], isAuditUiEnabled()),
        }))
        .filter((r) => r.permissions.length > 0),
      history,
    };
  } catch (error) {
    console.error("Error reading the granted permissions:", error);
    return { success: false, error: "Failed to load the permissions" };
  }
}

async function change(
  actor: Actor,
  input: { role: string; permission: string; granted: boolean },
  page: string,
): Promise<{ success: boolean; error?: string }> {
  const done = await setGrant(actor, {
    role: String(input?.role ?? ""),
    permission: String(input?.permission ?? ""),
    granted: input?.granted === true,
  });
  if (!done.ok) return { success: false, error: done.error };
  revalidatePath(page);
  return { success: true };
}

/** The restaurant owner's screen: what each role below them has been given. */
export async function getRoleGrants(): Promise<GrantsResult> {
  const who = await requirePermission("permissions:delegate");
  if (!who.ok) return { success: false, error: who.error };
  return read({ userId: who.userId, role: who.role, businessId: who.businessId }, RESTAURANT_ROLES);
}

export async function setRoleGrant(input: { role: string; permission: string; granted: boolean }): Promise<{ success: boolean; error?: string }> {
  const who = await requirePermission("permissions:delegate");
  if (!who.ok) return { success: false, error: who.error };
  return change({ userId: who.userId, role: who.role, businessId: who.businessId }, input, "/owner-dashboard/settings");
}

/** The super admin's screen: what platform admins have been given. */
export async function getPlatformGrants(): Promise<GrantsResult> {
  const who = await requirePermission("platform:permissions.delegate");
  if (!who.ok) return { success: false, error: who.error };
  return read({ userId: who.userId, role: who.role, businessId: "" }, PLATFORM_ROLES);
}

export async function setPlatformGrant(input: { role: string; permission: string; granted: boolean }): Promise<{ success: boolean; error?: string }> {
  const who = await requirePermission("platform:permissions.delegate");
  if (!who.ok) return { success: false, error: who.error };
  return change({ userId: who.userId, role: who.role, businessId: "" }, input, "/super-admin-dashboard/permissions");
}
