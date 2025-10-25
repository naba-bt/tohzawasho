// app/api/auth/logout/route.ts
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";

export async function POST() {
  try {
    // Create server client
    const supabase = await createSupabaseServerClient();

    // Server-side logout - sign out from Supabase
    const { error } = await supabase.auth.signOut();

    if (error) {
      console.error("Server logout error:", error);
      // Continue even if there's an error - we still want to clear cookies
    }

    // Create response that will clear cookies
    const response = NextResponse.json({
      success: true,
      message: "Logged out successfully",
    });

    // Clear all possible auth-related cookies
    const cookieNames = [
      "sb-auth-token",
      "sb-refresh-token",
      "supabase-auth-token",
      "supabase.auth.token",
      "sb-localhost-auth-token",
      "sb-localhost-refresh-token",
    ];

    // Delete cookies by setting them to empty with expiration in the past
    cookieNames.forEach((name) => {
      response.cookies.set(name, "", {
        maxAge: 0,
        path: "/",
        secure: true,
        sameSite: "lax",
      });
    });

    // Also set cache-control headers to prevent caching
    response.headers.set(
      "Cache-Control",
      "no-cache, no-store, must-revalidate"
    );
    response.headers.set("Pragma", "no-cache");
    response.headers.set("Expires", "0");

    return response;
  } catch (error) {
    console.error("Logout API error:", error);

    // Always return success to ensure client can clear state
    // even if server logout fails
    const response = NextResponse.json({
      success: true,
      message: "Logged out successfully",
    });

    // Still attempt to clear cookies
    const cookieNames = [
      "sb-auth-token",
      "sb-refresh-token",
      "supabase-auth-token",
      "supabase.auth.token",
      "sb-localhost-auth-token",
      "sb-localhost-refresh-token",
    ];

    cookieNames.forEach((name) => {
      response.cookies.set(name, "", {
        maxAge: 0,
        path: "/",
        secure: true,
        sameSite: "lax",
      });
    });

    response.headers.set(
      "Cache-Control",
      "no-cache, no-store, must-revalidate"
    );
    response.headers.set("Pragma", "no-cache");
    response.headers.set("Expires", "0");

    return response;
  }
}
