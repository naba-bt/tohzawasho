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
export const SIGNED_IN_PAGES = ["/receipt", "/menu-preview", "/information-setup"] as const;

const within = (path: string, prefix: string): boolean => path === prefix || path.startsWith(`${prefix}/`);

export const isPublicPath = (path: string): boolean => PUBLIC_ROUTES.some((route) => within(path, route));

/** A page or route that needs a signed-in person. False for an address that matches nothing: the 404 page answers it. */
export const isProtectedPath = (path: string): boolean =>
  [...PLATFORM_AREAS, ...RESTAURANT_AREAS, ...SIGNED_IN_PAGES].some((prefix) => within(path, prefix));
