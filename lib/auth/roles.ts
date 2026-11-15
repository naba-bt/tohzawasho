// lib/auth/roles.ts
// One place that decides "may this signed-in user do this?" for server actions and API routes.
//
// It is an ALLOWLIST: a role that is not named gets nothing. That matters because roles are added
// over time (the planned `bar` role, for example) and a rolled-back or older code path must never
// treat an unfamiliar role as trusted. Unknown, missing or unreadable roles are refused, and so is
// a user with no business. The business always comes from the signed-in user, never from the request.
import { getCurrentUserContext } from "@/lib/auth/business";

export const OWNER_ONLY = ["restaurant-owner"] as const;
/** Staff ordering: the owner and, where a restaurant has one, a waiter (as the order page does today). */
export const OWNER_OR_WAITER = ["restaurant-owner", "waiter"] as const;

export const FORBIDDEN_MESSAGE = "You do not have permission to do this";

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
