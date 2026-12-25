// lib/auth/roles.ts
// One place that decides "may this signed-in user do this?" for server actions and API routes.
//
// It is an ALLOWLIST: a role that is not named gets nothing. That matters because roles are added
// over time (the planned `bar` role, for example) and a rolled-back or older code path must never
// treat an unfamiliar role as trusted. Unknown, missing or unreadable roles are refused, and so is
// a user with no business. The business always comes from the signed-in user, never from the request.
import { NextResponse } from "next/server";
import { getCurrentUserContext } from "@/lib/auth/business";
import {
  can,
  canWith,
  effectivePermissions,
  grantsThatGive,
  isDelegationEnabled,
  isRole,
  ROLE_SCOPE,
  type Permission,
  type Role,
} from "@/lib/auth/permissions";
import { readGrants } from "@/lib/auth/grants";
import { noteAccessDenied } from "@/lib/audit/security";
import { planRefusal } from "@/lib/plans/features";
import { PLAN_REFUSAL_MESSAGES, PLAN_UNREADABLE_MESSAGE, planRefusalOf } from "@/lib/plans/messages";
import { NO_ACCESS } from "@/lib/plans/state";
import { currentPlanAccess } from "@/lib/plans/subscription";

export const OWNER_ONLY = ["restaurant-owner"] as const;
/** Platform-level decisions (which restaurants get which features). A super admin has no business of their own. */
export const SUPER_ADMIN_ONLY = ["super-admin"] as const;
/** Staff ordering: the owner and, where a restaurant has one, a waiter (as the order page does today). */
export const OWNER_OR_WAITER = ["restaurant-owner", "waiter"] as const;

export const FORBIDDEN_MESSAGE = "You do not have permission to do this";

/** The staff roles an owner can give to an employee. The waiter role is optional and unchanged. */
export type StaffRoleName = "waiter" | "kitchen" | "bar";

/**
 * Creating `bar` accounts is switched off until the release with phase 2a (a role allowlist on every
 * server action) is live and is the rollback target (plan 14.9, D30): an older app version does not
 * refuse an unfamiliar role everywhere, so a `bar` user must not exist before that. Set
 * BAR_ROLE_ENABLED=true on the server when it is true. Existing `bar` users are never affected by it.
 */
export function isBarRoleEnabled(): boolean {
  return process.env.BAR_ROLE_ENABLED === "true";
}

/** The staff roles an owner can create right now. */
export function creatableStaffRoles(): StaffRoleName[] {
  return isBarRoleEnabled() ? ["waiter", "kitchen", "bar"] : ["waiter", "kitchen"];
}

/**
 * Resolve the signed-in user and require `permission` (lib/auth/permissions.ts). The new way to guard
 * an action: name what is being done, not which roles may do it.
 *
 * Business roles must have a business and get its id. Platform roles have none, so `businessId` is ""
 * for them and a platform permission can never be used to reach a restaurant's data by accident.
 *
 * The defaults decide first (`can`), at no extra cost. Only when they refuse, and the permission is one the role may
 * be GRANTED (plan phase 1b: DELEGABLE), and DELEGATED_PERMISSIONS_ENABLED is on, are the grants read: the signed-in
 * user's own restaurant's, or the platform's for a platform role. Never cached across requests.
 *
 * Last comes the restaurant's PLAN (docs/plans/subscription-plans.md, 12.5): what the role may do and the plan does not include
 * is refused too, with words of its own. Platform roles have no restaurant, so no plan is ever asked about for them.
 */
export async function requirePermission(permission: Permission): Promise<RoleCheck> {
  const context = await getCurrentUserContext();
  if (!context) return { ok: false, error: "User not authenticated" };

  if (!isRole(context.role) || !(can(context.role, permission) || (await grantedTo(context.role, context.businessId, permission)))) {
    await noteAccessDenied(context.userId, permission);
    return { ok: false, error: FORBIDDEN_MESSAGE };
  }

  if (ROLE_SCOPE[context.role] === "platform") {
    return { ok: true, userId: context.userId, businessId: "", role: context.role };
  }
  if (!context.businessId) return { ok: false, error: "Business not found" };

  // Not noted as a refused access: the person is allowed to do it, and the log is for people trying what they may not.
  const refused = await refusedByPlan(context.role, context.businessId, permission);
  if (refused) return { ok: false, error: refused };

  return { ok: true, userId: context.userId, businessId: context.businessId, role: context.role };
}

/** What to tell the person when the restaurant's plan refuses this, or null when it does not. Not being able to tell is a no. */
async function refusedByPlan(role: Role, businessId: string, permission: Permission): Promise<string | null> {
  try {
    const refusal = planRefusal(await currentPlanAccess(businessId), role, permission);
    return refusal && PLAN_REFUSAL_MESSAGES[refusal];
  } catch (error) {
    console.error("[roles] could not read the subscription:", (error as Error).message);
    return PLAN_UNREADABLE_MESSAGE;
  }
}

/**
 * The same decision as `requirePermission`, as yes or no and without recording a refusal: for a route that serves LESS to
 * someone who holds less, where asking is not an attempt. The route still guards itself with `requirePermission`.
 */
export async function holdsPermission(permission: Permission): Promise<boolean> {
  const context = await getCurrentUserContext();
  if (!context || !isRole(context.role)) return false;
  if (!can(context.role, permission) && !(await grantedTo(context.role, context.businessId, permission))) return false;
  if (ROLE_SCOPE[context.role] === "platform" || !context.businessId) return true;
  return (await refusedByPlan(context.role, context.businessId, permission)) === null;
}

async function grantedTo(role: Role, businessId: string | null, permission: Permission): Promise<boolean> {
  if (!isDelegationEnabled() || grantsThatGive(role, permission).length === 0) return false;
  if (ROLE_SCOPE[role] === "business" && !businessId) return false;
  try {
    return canWith(role, permission, await readGrants(role, businessId ?? ""));
  } catch (error) {
    // Cannot tell: the answer is no, the same as a role without the grant.
    console.error("[roles] could not read the granted permissions:", (error as Error).message);
    return false;
  }
}

/**
 * Everything the signed-in user may do, defaults plus grants, less what the restaurant's plan does not include, for screens
 * to show and hide the same things the server allows (the server check stays the only authority). Null when nobody is signed in.
 */
export async function getEffectivePermissions(): Promise<{ role: string | null; permissions: Permission[] } | null> {
  const context = await getCurrentUserContext();
  if (!context) return null;
  if (!isRole(context.role)) return { role: context.role, permissions: [] };
  let grants: readonly string[] = [];
  if (isDelegationEnabled()) {
    try {
      grants = await readGrants(context.role, context.businessId ?? "");
    } catch (error) {
      console.error("[roles] could not read the granted permissions:", (error as Error).message);
    }
  }
  const permissions = effectivePermissions(context.role, grants);
  if (ROLE_SCOPE[context.role] === "platform" || !context.businessId) return { role: context.role, permissions };
  const { role, businessId } = context;
  const plan = await currentPlanAccess(businessId).catch((error) => {
    console.error("[roles] could not read the subscription:", (error as Error).message);
    return NO_ACCESS; // cannot tell: show only what works without a plan, as the server would allow no more
  });
  return { role, permissions: permissions.filter((permission) => planRefusal(plan, role, permission) === null) };
}

/**
 * `requirePermission` for API route handlers: the same decision, answered the way the platform routes always did
 * (401 "Unauthorized" when nobody is signed in, 403 "Access denied" when the role may not do it). When it is the plan that
 * refuses, the 403 says so: the person is allowed, so "Access denied" would send them looking for the wrong thing.
 */
export async function requirePermissionForRoute(
  permission: Permission,
): Promise<{ ok: true; userId: string; businessId: string; role: string } | { ok: false; response: NextResponse }> {
  const guard = await requirePermission(permission);
  if (guard.ok) return guard;
  const signedOut = guard.error === "User not authenticated";
  const byPlan = planRefusalOf(guard.error) !== null || guard.error === PLAN_UNREADABLE_MESSAGE;
  return {
    ok: false,
    response: NextResponse.json(
      { success: false, error: signedOut ? "Unauthorized" : byPlan ? guard.error : "Access denied" },
      { status: signedOut ? 401 : 403 },
    ),
  };
}

export type RoleCheck =
  | { ok: true; userId: string; businessId: string; role: string }
  | { ok: false; error: string };

/**
 * Resolve the signed-in user and require one of `allowed`.
 * Returns the user's business on success; an error message to hand back otherwise.
 *
 * `needBusiness: false` is for the few steps an owner takes before a business exists (the first
 * business setup); the role is still checked, and `businessId` is then "" when there is none.
 */
export async function requireRole(
  allowed: readonly string[],
  options: { needBusiness?: boolean } = {},
): Promise<RoleCheck> {
  const needBusiness = options.needBusiness ?? true;
  const context = await getCurrentUserContext();
  if (!context) return { ok: false, error: "User not authenticated" };

  // Fail closed: no role, or a role that is not on the list, gets nothing.
  if (!context.role || !allowed.includes(context.role)) {
    return { ok: false, error: FORBIDDEN_MESSAGE };
  }
  if (needBusiness && !context.businessId) {
    return { ok: false, error: "Business not found" };
  }

  return {
    ok: true,
    userId: context.userId,
    businessId: context.businessId ?? "",
    role: context.role,
  };
}
