// GET /api/staff/billing-reminder: the reminder that belongs on top of the owner's pages now (lib/plans/banner.ts). The shared layout
// reads it once and is then kept while the owner moves between pages, so an open page asks here whether it is still the right one
// (lib/client/banner-watch.ts). Null for everyone who gets no reminder; the restaurant always comes from the session.
import { readBanner } from "@/lib/plans/banner";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    return Response.json({ banner: await readBanner() }, { headers: noStore });
  } catch (error) {
    console.error("Error reading the billing reminder:", error);
    return Response.json({ error: "Failed to read the reminder" }, { status: 500, headers: noStore });
  }
}
