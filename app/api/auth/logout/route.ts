// app/api/auth/logout/route.ts
import { destroySession, getSessionUser } from "@/lib/auth/session";
import { recordLogout } from "@/lib/audit/security";
import { NextResponse } from "next/server";
import { log, requestIdOf } from "@/lib/log";

export async function POST(request: Request) {
  try {
    // Who is signing out has to be read before the session is gone; the event is best effort and never changes the answer.
    const who = await getSessionUser().catch(() => null);
    await destroySession();
    if (who) await recordLogout(request.headers, who.id);
  } catch (error) {
    // Still report success so the client clears its state and redirects.
    log.error("logout failed unexpectedly", { requestId: requestIdOf(request.headers), error });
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
