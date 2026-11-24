// lib/auth/roles.ts
// One place that decides "may this signed-in user do this?" for server actions and API routes.
//
// It is an ALLOWLIST: a role that is not named gets nothing. That matters because roles are added
// over time (the planned `bar` role, for example) and a rolled-back or older code path must never
// treat an unfamiliar role as trusted. Unknown, missing or unreadable roles are refused, and so is
// a user with no business. The business always comes from the signed-in user, never from the request.
import { getCurrentUserContext } from "@/lib/auth/business";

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
