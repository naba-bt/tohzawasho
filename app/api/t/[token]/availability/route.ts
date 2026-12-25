// app/api/t/[token]/availability/route.ts
// PUBLIC and unauthenticated on purpose: it answers one question for anyone holding a table's QR
// link, "which dishes are sold out right now?", and nothing else (item ids only). The customer
// menu page is cached for 15 minutes, so open menus poll this to show the owner's change within
// seconds. It also says whether ordering from the phone is on and whether the owner paused it (the page
// carries only the state it was built with). It is only a mirror: placing an order checks the dishes and
// the switches again on the server.
import { NextResponse } from "next/server";
import { resolveTableToken } from "@/lib/actions/table/actions";
import { getOrderingState, getSoldOutItemIds } from "@/lib/menu/availability";
import { takeawayEnabled } from "@/lib/billing/switches";

export const dynamic = "force-dynamic";

// Never cached by a browser or a proxy: the answer is tiny and has to be fresh.
const NO_STORE = { "Cache-Control": "no-store" };

// Table tokens are exactly 12 letters and digits (the database default and Replace QR both make
// 12 characters of a UUID; the dev seed uses the same length). Rejecting anything else up front
// keeps junk from costing a database lookup and a cache entry for a token that cannot exist.
const TOKEN_PATTERN = /^[A-Za-z0-9]{12}$/;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;

  if (!TOKEN_PATTERN.test(token)) {
    return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }

  try {
    // A lookup the database could not answer is "unavailable", never "not found": the open menu keeps what it shows.
    const ids = await resolveTableToken(token);
    if (!ids) {
      return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
    }

    const [soldOut, { unavailable, ...ordering }] = await Promise.all([getSoldOutItemIds(ids.businessId), getOrderingState(ids.businessId)]);
    // The restaurant's subscription has ended: an open menu is told so and closes (docs/plans/subscription-plans.md, 9.5).
    if (unavailable) return NextResponse.json({ soldOut: [], ordering: { ...ordering, toGo: false }, unavailable }, { headers: NO_STORE });
    // `toGo`: a guest may mark a dish to take away (takeaway is switched on). A mirror only: the add checks it again.
    return NextResponse.json({ soldOut, ordering: { ...ordering, toGo: takeawayEnabled() } }, { headers: NO_STORE });
  } catch (error) {
    console.error("Error reading the live menu state:", error);
    // The screen keeps what it already shows when this fails.
    return NextResponse.json({ error: "Unavailable" }, { status: 503, headers: NO_STORE });
  }
}
