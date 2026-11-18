// POST /api/internal/tick: the once-a-minute job runner (plan 14.8). A timer on the server calls it with
// `Authorization: Bearer $CRON_SECRET`. The secret is compared in constant time; with no secret set the
// endpoint is off (it answers 503 and does nothing), so a deployment that forgot it is not an open door.
// The answer says only whether it ran and how much it did.
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { runTick } from "@/lib/jobs/tick";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// Hash both sides first so the comparison is over equal-length values whatever the caller sent.
const sameSecret = (given: string, expected: string) =>
  timingSafeEqual(createHash("sha256").update(given).digest(), createHash("sha256").update(expected).digest());

export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("[tick] CRON_SECRET is not set; the tick is off");
    return NextResponse.json({ ok: false, error: "Not configured" }, { status: 503, headers: NO_STORE });
  }
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (!given || !sameSecret(given, secret)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }
  try {
    return NextResponse.json({ ok: true, ...(await runTick()) }, { headers: NO_STORE });
  } catch (error) {
    // The next tick retries; the log has the detail.
    console.error("[tick] failed:", error);
    return NextResponse.json({ ok: false, error: "Failed" }, { status: 500, headers: NO_STORE });
  }
}
