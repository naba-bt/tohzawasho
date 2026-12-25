// app/api/r/[businessId]/availability/route.ts
// PUBLIC and unauthenticated on purpose, like /api/t/[token]/availability: the restaurant's own menu page (view only,
// where a phone goes when its visit at a table ended, plan next-party 3.8) asks "which dishes are sold out right now?"
// and nothing else (item ids only). The page is cached for 15 minutes, so it polls this to show the owner's change.
import { NextResponse } from "next/server";
import { getOrderingState, getSoldOutItemIds, isKnownRestaurant } from "@/lib/menu/availability";
import { isEnforced } from "@/lib/plans/enforced";
import { isUuid } from "@/lib/utils/uuid";

export const dynamic = "force-dynamic";

// Never cached by a browser or a proxy: the answer is tiny and has to be fresh.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  // A restaurant id is a UUID; anything else is not looked up.
  if (!isUuid(businessId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }
  try {
    // Unlike a table token, any UUID can be sent here: one that is not a restaurant is answered "not found" before
    // the sold-out list is read, so it costs one small lookup and leaves nothing cached.
    if (!(await isKnownRestaurant(businessId))) {
      return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
    }
    // A restaurant whose subscription has ended: an open menu is told so and closes (docs/plans/subscription-plans.md, 9.5).
    if (isEnforced() && (await getOrderingState(businessId)).unavailable) {
      return NextResponse.json({ soldOut: [], unavailable: true }, { headers: NO_STORE });
    }
    return NextResponse.json({ soldOut: await getSoldOutItemIds(businessId) }, { headers: NO_STORE });
  } catch (error) {
    console.error("Error reading the restaurant's sold-out dishes:", error);
    // The screen keeps what it already shows when this fails.
    return NextResponse.json({ error: "Unavailable" }, { status: 503, headers: NO_STORE });
  }
}
