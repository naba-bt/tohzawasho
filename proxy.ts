// proxy.ts (Next.js 16 renamed middleware to proxy; runs on the Node.js runtime)
import { createServerClient } from "@supabase/ssr";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

// Routes that don't require authentication
const publicRoutes = [
  "/",
  "/about",
  "/restaurants",
  "/contact",
  "/login",
  "/signup",
  "/forgot-password",
  "/verify-otp",
  "/reset-password",
  "/menu",
  "/t",
];

// Routes that require super-admin role
const superAdminRoutes = ["/super-admin-dashboard", "/api/admin"];

// Routes that require restaurant-owner role
const restaurantOwnerRoutes = [
  "/owner-dashboard",
  "/restaurant-dashboard",
  "/api/restaurant",
];

export async function proxy(request: NextRequest) {
  // --- SEO: Redirect www to non-www to prevent duplicate content ---
  const host = request.headers.get("host") || "";
  if (host.startsWith("www.")) {
    const newHost = host.replace(/^www\./, "");
    const redirectUrl = new URL(request.url);
    redirectUrl.host = newHost;
    return NextResponse.redirect(redirectUrl, { status: 308 });
  }

  const response = NextResponse.next();

  // Create Supabase client for middleware
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value, options }) =>
            request.cookies.set(name, value),
          );
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
          // Cache-Control/Expires/Pragma from @supabase/ssr so a CDN never
          // caches a response that carries refreshed auth cookies.
          Object.entries(headers).forEach(([key, value]) =>
            response.headers.set(key, value),
          );
        },
      },
    },
  );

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

  // 🔥 CRITICAL FIX: Check if it's a public route - MUST include /menu routes
  if (
    publicRoutes.some((route) => path === route || path.startsWith(`${route}/`))
  ) {
    return response;
  }

  // Get authenticated user (more secure than getSession)
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // If no user and trying to access protected route, redirect to login
  if (!user) {
    // Allow api routes to return their own unauthorized responses
    if (path.startsWith("/api/")) {
      return response;
    }

    const redirectUrl = new URL("/login", request.url);
    return NextResponse.redirect(redirectUrl);
  }

  // Get user profile for role-based authorization
  const { data: profile } = await supabase
    .from("user_profiles")
    .select("role, status, first_login")
    .eq("id", user.id)
    .single();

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
    profile?.role !== "waiter" &&
    profile?.role !== "kitchen" &&
    path !== "/information-setup" &&
    !path.startsWith("/api/")
  ) {
    const redirectUrl = new URL("/information-setup", request.url);
    return NextResponse.redirect(redirectUrl);
  }

  // Check if super-admin routes and not API routes
  if (
    superAdminRoutes.some((route) => path.startsWith(route)) &&
    profile?.role !== "super-admin" &&
    !path.startsWith("/api/")
  ) {
    if (profile?.role === "restaurant-owner") {
      return NextResponse.redirect(
        new URL("/owner-dashboard/dashboard", request.url),
      );
    }
    if (profile?.role === "waiter" || profile?.role === "kitchen") {
      return NextResponse.redirect(
        new URL("/owner-dashboard/order", request.url),
      );
    }
    return NextResponse.redirect(new URL("/login", request.url));
  }

  // Check if restaurant-owner routes and not API routes
  if (
    restaurantOwnerRoutes.some((route) => path.startsWith(route)) &&
    profile?.role !== "restaurant-owner" &&
    profile?.role !== "waiter" &&
    profile?.role !== "kitchen" &&
    !path.startsWith("/api/")
  ) {
    if (profile?.role === "super-admin") {
      return NextResponse.redirect(
        new URL("/super-admin-dashboard/dashboard", request.url),
      );
    }
    return NextResponse.redirect(new URL("/login", request.url));
  }

  // Waiters/kitchen can ONLY access the order page — redirect everything else to it
  if (
    (profile?.role === "waiter" || profile?.role === "kitchen") &&
    restaurantOwnerRoutes.some((route) => path.startsWith(route)) &&
    !path.startsWith("/owner-dashboard/order") &&
    !path.startsWith("/api/")
  ) {
    return NextResponse.redirect(
      new URL("/owner-dashboard/order", request.url),
    );
  }

  // Bills (/receipt/*) are for owners and waiters. Kitchen staff only handle
  // preparation, so send them back to the order page. getReceiptData enforces
  // the same rule server-side; this is defense in depth.
  if (
    profile?.role === "kitchen" &&
    (path === "/receipt" || path.startsWith("/receipt/"))
  ) {
    return NextResponse.redirect(new URL("/owner-dashboard/order", request.url));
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
     * And exclude all common static file extensions
     */
    "/((?!_next/static|_next/image|favicon.ico|menu/|t/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|woff|woff2|ttf|eot|json|xml|txt|pdf)$).*)",
  ],
};
