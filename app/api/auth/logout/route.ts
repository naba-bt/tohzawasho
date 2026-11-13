// app/api/auth/logout/route.ts
import { destroySession } from "@/lib/auth/session";
import { NextResponse } from "next/server";

export async function POST() {
  try {
    await destroySession();
  } catch (error) {
    // Still report success so the client clears its state and redirects.
    console.error("Logout API error:", error);
  }

  const response = NextResponse.json({
    success: true,
    message: "Logged out successfully",
  });
  response.headers.set("Cache-Control", "no-cache, no-store, must-revalidate");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Expires", "0");
  return response;
}
