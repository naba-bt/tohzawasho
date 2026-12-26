// lib/auth/route-areas.ts
// Which addresses the proxy guards. Pure, so the proxy and the test that walks app/ read the same lists.
//
// Two lists, and a rule for everything else:
//   - PUBLIC: pages anyone may open.
//   - PROTECTED: the areas that need a signed-in person (and the right role). The proxy sends a signed-out visitor to
//     /login, and checks the role of a signed-in one.
//   - Anything else matches no page, so the proxy leaves it alone and the app's 404 page answers it, signed in or out.
//     (It used to send every unlisted address to /login, so a mistyped link looked like a login problem.)
//
// A new page must be in one of the two lists, or it would be a 404 for everyone: __tests__/route-areas.test.ts walks app/
// and fails when a page is in neither. A page added under a protected prefix is guarded without touching this file.

/** Pages anyone may open. A path is public when it is one of these or below one (so "/menu" covers "/menu/<id>"). */
export const PUBLIC_ROUTES = [
  "/",
  "/about",
  "/restaurants",
  "/business-owners",
  "/contact",
  "/login",
  "/signup",
  "/forgot-password",
  "/verify-otp",
  "/recover", // the page an account-recovery link opens; it shows nothing without a live token
  "/invite", // the page an invitation e-mail opens; it shows nothing without a live token
  "/reset-password",
  "/menu",
  "/t",
  "/storage", // file serving; the route itself guards private buckets
  "/api/health", // container health check; answers ok/not ok only
] as const;

/** Areas for the platform roles (super admin and platform admin). */
export const PLATFORM_AREAS = ["/super-admin-dashboard", "/api/admin"] as const;

/** Areas for the restaurant roles (owner and restaurant admin get all of it; waiter, kitchen and bar only the order page). */
export const RESTAURANT_AREAS = ["/owner-dashboard", "/restaurant-dashboard", "/api/restaurant"] as const;

/** Pages that need a signed-in person but belong to no one area. */
export const SIGNED_IN_PAGES = ["/receipt", "/invoice", "/menu-preview", "/information-setup"] as const;

/**
 * The pages that really exist in the two dashboards. The proxy sends a person away from a page they may not use, and says
 * so ("no access") only when the page is real: an address that matches no page would be a 404 for anyone, and telling a
 * waiter who mistyped one that they have no access would be wrong. __tests__/route-areas.test.ts fails when this list and
 * the pages under app/ differ, so it cannot go stale.
 */
export const OWNER_DASHBOARD_PAGES = [
  "/owner-dashboard",
  "/owner-dashboard/activity",
  "/owner-dashboard/billing",
  "/owner-dashboard/dashboard",
  "/owner-dashboard/employee",
  "/owner-dashboard/guide",
  "/owner-dashboard/menu-setup",
  "/owner-dashboard/order",
  "/owner-dashboard/profile",
  "/owner-dashboard/settings",
  "/owner-dashboard/setup",
  "/owner-dashboard/tables",
  "/owner-dashboard/transactions",
] as const;

export const PLATFORM_DASHBOARD_PAGES = [
  "/super-admin-dashboard/account",
  "/super-admin-dashboard/account-history",
  "/super-admin-dashboard/activity",
  "/super-admin-dashboard/billing",
  "/super-admin-dashboard/billing/[businessId]",
  "/super-admin-dashboard/dashboard",
  "/super-admin-dashboard/pending-registrations",
  "/super-admin-dashboard/permissions",
  "/super-admin-dashboard/platform-admins",
  "/super-admin-dashboard/restaurants",
  "/super-admin-dashboard/sign-in-methods",
] as const;

// A folder in [brackets] stands for one part of the address, whatever it is.
const DASHBOARD_PAGES: readonly RegExp[] = [...OWNER_DASHBOARD_PAGES, ...PLATFORM_DASHBOARD_PAGES].map(
  (page) => new RegExp(`^${page.replace(/\[[^\]]+\]/g, "[^/]+")}/?$`),
);

/** Is this the address of a dashboard page that exists (a trailing slash does not matter)? */
export const isDashboardPage = (path: string): boolean => DASHBOARD_PAGES.some((page) => page.test(path));

const within = (path: string, prefix: string): boolean => path === prefix || path.startsWith(`${prefix}/`);

export const isPublicPath = (path: string): boolean => PUBLIC_ROUTES.some((route) => within(path, route));

/** A page or route that needs a signed-in person. False for an address that matches nothing: the 404 page answers it. */
export const isProtectedPath = (path: string): boolean =>
  [...PLATFORM_AREAS, ...RESTAURANT_AREAS, ...SIGNED_IN_PAGES].some((prefix) => within(path, prefix));
