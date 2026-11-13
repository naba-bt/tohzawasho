// app/api/auth/cleanup-expired-tokens/route.ts
import { timingSafeEqual } from "crypto";
import PasswordResetService from "@/lib/services/password-reset";
import { pruneStaleAuthData } from "@/lib/auth/session";
import { NextResponse } from "next/server";

// Housekeeping for a scheduled job: drops expired password-reset tokens, expired sessions and
// old login-throttling rows. It is not for browsers, so it needs the CRON_SECRET as a bearer
// token and refuses every call while no secret is configured.
function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;

  const header = request.headers.get("authorization") ?? "";
  const given = Buffer.from(header);
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    await PasswordResetService.cleanupExpiredTokens();
    const pruned = await pruneStaleAuthData();

    return NextResponse.json({
      success: true,
      message: "Expired tokens, sessions and attempts cleaned up",
      pruned,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Cleanup error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}

// Health check endpoint
export async function GET() {
  return NextResponse.json({
    status: "OK",
    message: "Password reset service is running",
    timestamp: new Date().toISOString(),
  });
}
