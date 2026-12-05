// proxy.ts (Next.js 16 renamed middleware to proxy; runs on the Node.js runtime, so the pg driver is available)
import { getContextByToken, SESSION_COOKIE } from "@/lib/auth/session";
import {
  homeFor,
  isPlatformRole,
  isRestaurantManagerRole,
  isStaffRole,
  needsFirstLoginSetup,
  withNoAccessNotice,
} from "@/lib/auth/routing";
import { isDelegationEnabled } from "@/lib/auth/permissions";
import { GRANTABLE_PAGE_PATHS } from "@/lib/owner/pages";
import { REQUEST_ID_HEADER, newRequestId } from "@/lib/audit/request-id";
import { PLATFORM_AREAS, RESTAURANT_AREAS, isDashboardPage, isProtectedPath, isPublicPath } from "@/lib/auth/route-areas";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

// Which addresses are public, which are guarded and which match nothing: lib/auth/route-areas.ts.
const superAdminRoutes: readonly string[] = PLATFORM_AREAS;
const restaurantOwnerRoutes: readonly string[] = RESTAURANT_AREAS;

// Where a person goes when they opened a page they may not use. The "no access" notice goes with it only when that page
// exists: an address that matches no page is nothing they were refused (lib/auth/route-areas.ts).
const sentAway = (path: string, home: string): string => (isDashboardPage(path) ? withNoAccessNotice(home) : home);

export async function proxy(request: NextRequest) {
  // --- SEO: Redirect www to non-www to prevent duplicate content ---
  const host = request.headers.get("host") || "";
  if (host.startsWith("www.")) {
    const newHost = host.replace(/^www\./, "");
    // Use the public Host header: request.url can contain the container's port.
    const redirectUrl = new URL(`${request.nextUrl.protocol}//${newHost}`);
    redirectUrl.pathname = request.nextUrl.pathname;
    redirectUrl.search = request.nextUrl.search;
    return NextResponse.redirect(redirectUrl, { status: 308 });
  }

  // One id per request, so the audit rows and log lines of a request can be tied together (docs/plans/audit-logging.md,
  // section 7). It is forwarded to the page, action or route on the request, and sent back on the response. An id that
  // arrives from outside is ignored and replaced: the id is always made here. The response header is set on the response object, not
  // through NextResponse.next({ headers }), which the Next.js docs advise against.
  const requestId = newRequestId();
  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.set(REQUEST_ID_HEADER, requestId);
  const response = NextResponse.next({ request: { headers: forwardedHeaders } });
  response.headers.set(REQUEST_ID_HEADER, requestId);

  // Get the pathname from the URL
  const path = request.nextUrl.pathname;

  // CRITICAL FIX: Early return for ALL static assets and images
  if (
    path.startsWith("/_next/") || // Next.js static files
    path.startsWith("/images/") || // Images folder
    path.startsWith("/icons/") || // Icons folder
    path.startsWith("/static/") || // Static files
    path.startsWith("/public/") || // Public folder
    path.includes("/favicon") || // Favicon files
    path.endsWith(".svg") || // SVG files
    path.endsWith(".png") || // PNG files
    path.endsWith(".jpg") || // JPG files
    path.endsWith(".jpeg") || // JPEG files
    path.endsWith(".gif") || // GIF files
    path.endsWith(".webp") || // WebP files
    path.endsWith(".ico") || // Icon files
    path.endsWith(".css") || // CSS files
    path.endsWith(".js") || // JavaScript files
    path.endsWith(".woff") || // Font files
    path.endsWith(".woff2") || // Font files
    path.endsWith(".ttf") || // Font files
    path.endsWith(".eot") || // Font files
    path.endsWith(".json") || // JSON files
    path.endsWith(".xml") || // XML files
    path.endsWith(".txt") || // Text files
    path.endsWith(".pdf") || // PDF files
    // Specific files from your app
    path === "/restaurant-illustration.svg" || // Landing page illustration
    path === "/auth-bg-img.svg" // Auth background
  ) {
    return response;
  }

  // A public page needs nothing from us.
  if (isPublicPath(path)) {
    return response;
  }

  // An address that is neither public nor one of the guarded areas matches no page: leave it to the app's 404 page, for a
  // signed-out visitor as for a signed-in one (lib/auth/route-areas.ts). Without this a mistyped link went to /login.
  if (!isProtectedPath(path)) {
    return response;
  }

  // Look up the session (and profile for role checks) from the session cookie
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const session = token ? await getContextByToken(token) : null;

  // If no session and trying to access protected route, redirect to login
  if (!session) {
    // Allow api routes to return their own unauthorized responses
    if (path.startsWith("/api/")) {
      return response;
    }

    const redirectUrl = new URL("/login", request.url);
    return NextResponse.redirect(redirectUrl);
  }

  // Profile fields for role-based authorization
  const profile = session;

  // Allow information-setup access for all users with first_login=true
  if (path === "/information-setup") {
    if (profile?.first_login === true) {
      return response;
    }
  }

  // If user is not approved, sign them out and redirect to login
  // (Waiters are always approved so this effectively only blocks pending/rejected owners)
  if (profile?.status !== "approved" && !path.startsWith("/api/")) {
    const redirectUrl = new URL("/login", request.url);
    return NextResponse.redirect(redirectUrl);
  }

  // If first login and trying to access any page other than information-setup
  // Waiters skip this — they never have first_login=true
  if (
    profile?.first_login &&
    needsFirstLoginSetup(profile?.role) &&
    path !== "/information-setup" &&
    !path.startsWith("/api/")
  ) {
    const redirectUrl = new URL("/information-setup", request.url);
    return NextResponse.redirect(redirectUrl);
  }

  // Platform pages are for the platform roles. Anyone else goes to their own area (or to /login if the role is unknown).
  if (
    superAdminRoutes.some((route) => path.startsWith(route)) &&
    !isPlatformRole(profile?.role) &&
    !path.startsWith("/api/")
  ) {
    const home = homeFor(profile?.role);
    return NextResponse.redirect(new URL(home ? sentAway(path, home) : "/login", request.url));
  }

  // Restaurant pages are for the restaurant roles. A platform user goes to the platform area; an unknown role to /login.
  if (
    restaurantOwnerRoutes.some((route) => path.startsWith(route)) &&
    !isRestaurantManagerRole(profile?.role) &&
    !isStaffRole(profile?.role) &&
    !path.startsWith("/api/")
  ) {
    return NextResponse.redirect(
      new URL(isPlatformRole(profile?.role) ? sentAway(path, homeFor(profile?.role) as string) : "/login", request.url),
    );
  }

  // Waiters/kitchen/bar can ONLY access the order page — redirect everything else to it. The exception is a waiter, and
  // only while owner-granted permissions are switched on: the pages a grant can open are reachable, and each of them
  // asks for its permission before it shows anything (lib/auth/page-guard.ts). The proxy reads no grants itself.
  if (
    isStaffRole(profile?.role) &&
    restaurantOwnerRoutes.some((route) => path.startsWith(route)) &&
    !path.startsWith("/owner-dashboard/order") &&
    !(profile?.role === "waiter" && isDelegationEnabled() && GRANTABLE_PAGE_PATHS.some((route) => path.startsWith(route))) &&
    !path.startsWith("/api/")
  ) {
    // The bare /owner-dashboard (a bookmark) is staff's home, not a page they may not use: no notice for that one.
    const bareHome = path === "/owner-dashboard" || path === "/owner-dashboard/";
    return NextResponse.redirect(new URL(bareHome ? "/owner-dashboard/order" : sentAway(path, "/owner-dashboard/order"), request.url));
  }

  // Bills (/receipt/*) are for owners and waiters. Kitchen and bar staff only handle
  // preparation, so send them back to the order page. getReceiptData enforces
  // the same rule server-side; this is defense in depth.
  if (
    (profile?.role === "kitchen" || profile?.role === "bar") &&
    (path === "/receipt" || path.startsWith("/receipt/"))
  ) {
    return NextResponse.redirect(new URL(withNoAccessNotice("/owner-dashboard/order"), request.url));
  }

  // User can access the requested page
  return response;
}

// FIXED CONFIG: Properly exclude all static assets from middleware processing
export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - menu/ and t/ (the public customer menu: it needs no auth check, and skipping the
     *   proxy lets the CDN serve the cached page without a function call first)
     * - storage/ (file serving: public, the route itself guards private buckets)
     * And exclude all common static file extensions
     */
    "/((?!_next/static|_next/image|favicon.ico|menu/|t/|storage/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|woff|woff2|ttf|eot|json|xml|txt|pdf)$).*)",
  ],
};
