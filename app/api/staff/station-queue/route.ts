// GET /api/staff/station-queue?station=kitchen|bar: the kitchen's or the bar's queue, what the station screen refreshes.
// The same function the screen called as a Server Action (it checks who is asking); a plain route so a refresh that
// hangs cannot hold the screen's Start and Ready taps behind it (audit F14/#128).
import type { NextRequest } from "next/server";
import { getStationQueue } from "@/lib/actions/station/actions";
import { planForScreen } from "@/lib/auth/current-plan";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const station = request.nextUrl.searchParams.get("station");
  const result = await getStationQueue(station === "kitchen" || station === "bar" ? station : undefined);
  // With a refusal, whether it is because of the plan: the screen then loads its page again.
  return Response.json(result.success ? result : { ...result, plan: await planForScreen() }, { headers: { "Cache-Control": "no-store" } });
}
