// lib/actions/invites/actions.ts
"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth/roles";
import { listAdmins, removeAccount, type Actor, type AdminRow } from "@/lib/auth/accounts";
import { invitableRolesFor, listInvites, type InvitableRole, type InviteRow } from "@/lib/auth/invites";

// The admin screens: who the admins are, which invitations are out, and removing an admin. Inviting, resending and
// revoking go through the two routes under /api/invites (same-origin only). Who may do what to whom is decided in
// lib/auth/accounts.ts and lib/auth/invites.ts; these only read the caller and translate.

export interface AdminsView {
  admins: AdminRow[];
  invites: InviteRow[];
  /** Whether an invitation can be sent right now (the switches are on and Google is open to this role). */
  canInvite: boolean;
}
export type AdminsResult = { success: true; view: AdminsView } | { success: false; error: string };

async function view(actor: Actor, role: InvitableRole): Promise<AdminsResult> {
  try {
    const [admins, invites] = await Promise.all([listAdmins(actor, role), listInvites(actor)]);
    return { success: true, view: { admins, invites, canInvite: invitableRolesFor(actor.role).includes(role) } };
  } catch (error) {
    console.error("Error reading the admins:", error);
    return { success: false, error: "Failed to load the admins" };
  }
}

/** The restaurant admins of the caller's restaurant, and the invitations sent for it. */
export async function getRestaurantAdmins(): Promise<AdminsResult> {
  const guard = await requirePermission("restaurant-admin:manage");
  if (!guard.ok) return { success: false, error: guard.error };
  return view({ userId: guard.userId, role: guard.role, businessId: guard.businessId }, "restaurant-admin");
}

export async function removeRestaurantAdmin(adminId: string): Promise<{ success: boolean; error?: string }> {
  const guard = await requirePermission("restaurant-admin:manage");
  if (!guard.ok) return { success: false, error: guard.error };
  const removed = await removeAccount({ userId: guard.userId, role: guard.role, businessId: guard.businessId }, adminId, "restaurant-admin");
  if (!removed.ok) return { success: false, error: removed.error };
  revalidatePath("/owner-dashboard/employee");
  return { success: true };
}

/** The platform admins, and the invitations sent for the platform. */
export async function getPlatformAdmins(): Promise<AdminsResult> {
  const guard = await requirePermission("platform-admin:manage");
  if (!guard.ok) return { success: false, error: guard.error };
  return view({ userId: guard.userId, role: guard.role, businessId: "" }, "platform-admin");
}

export async function removePlatformAdmin(adminId: string): Promise<{ success: boolean; error?: string }> {
  const guard = await requirePermission("platform-admin:manage");
  if (!guard.ok) return { success: false, error: guard.error };
  const removed = await removeAccount({ userId: guard.userId, role: guard.role, businessId: "" }, adminId, "platform-admin");
  if (!removed.ok) return { success: false, error: removed.error };
  revalidatePath("/super-admin-dashboard/platform-admins");
  return { success: true };
}
