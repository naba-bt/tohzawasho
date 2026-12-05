// lib/auth/routing.ts
// Which AREA of the app a role belongs to. Pure, so the proxy, the sign-in redirect, the navigation and the route
// guards all read the same answer. This is only about where a person is sent and what is shown: whether an action
// is allowed is always decided by the permission map (lib/auth/permissions.ts) on the server.
import { isRole, ROLE_SCOPE, type Role } from "@/lib/auth/permissions";

export const STAFF_ROLES: readonly Role[] = ["waiter", "kitchen", "bar"];
export const PLATFORM_ROLES: readonly Role[] = ["super-admin", "platform-admin"];
/** Roles that get the whole restaurant dashboard (as far as their permissions reach). */
export const RESTAURANT_MANAGER_ROLES: readonly Role[] = ["restaurant-owner", "restaurant-admin"];

export const isStaffRole = (role: string | null | undefined): boolean => isRole(role) && STAFF_ROLES.includes(role);
export const isPlatformRole = (role: string | null | undefined): boolean => isRole(role) && ROLE_SCOPE[role] === "platform";
export const isRestaurantManagerRole = (role: string | null | undefined): boolean =>
  isRole(role) && RESTAURANT_MANAGER_ROLES.includes(role);

/** Only these two have a first-login business or platform setup step; the new roles are created ready to use. */
export const needsFirstLoginSetup = (role: string | null | undefined): boolean =>
  role === "restaurant-owner" || role === "super-admin";

/** The page each area opens on. */
export const PLATFORM_HOME = "/super-admin-dashboard/dashboard";
export const RESTAURANT_HOME = "/owner-dashboard";
export const STAFF_HOME = "/owner-dashboard/order";

/**
 * The notice a person is sent back with when they opened a page they may not use. Without it they were moved to
 * another page and told nothing. The dashboards show it once and drop it from the address (components/errors/NoAccessNotice.tsx).
 */
export const NO_ACCESS_NOTICE = "no_access";
export const withNoAccessNotice = (path: string): string => `${path}${path.includes("?") ? "&" : "?"}notice=${NO_ACCESS_NOTICE}`;

/** Where a role goes when it opens an area that is not its own. */
export function homeFor(role: string | null | undefined): string | null {
  if (isPlatformRole(role)) return PLATFORM_HOME;
  if (isRestaurantManagerRole(role)) return RESTAURANT_HOME;
  if (isStaffRole(role)) return STAFF_HOME;
  return null; // an unknown role has no home: callers send it to /login
}
