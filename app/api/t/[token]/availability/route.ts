// app/api/t/[token]/availability/route.ts
// PUBLIC and unauthenticated on purpose: it answers one question for anyone holding a table's QR
// link, "which dishes are sold out right now?", and nothing else (item ids only). The customer
// menu page is cached for 15 minutes, so open menus poll this to show the owner's change within
// seconds. It is only a mirror: placing an order checks availability again on the server.
import { NextResponse } from "next/server";
import { resolveTableToken } from "@/lib/actions/table/actions";
import { getSoldOutItemIds } from "@/lib/menu/availability";

export const dynamic = "force-dynamic";

// Never cached by a browser or a proxy: the answer is tiny and has to be fresh.
const NO_STORE = { "Cache-Control": "no-store" };

// Table tokens are short letters and digits. Rejecting anything else up front keeps junk from
// creating cache entries for tokens that can never exist.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;

  if (!TOKEN_PATTERN.test(token)) {
    return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }

  const ids = await resolveTableToken(token);
  if (!ids) {
    return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }

  try {
    const soldOut = await getSoldOutItemIds(ids.businessId);
    return NextResponse.json({ soldOut }, { headers: NO_STORE });
  } catch (error) {
    console.error("Error reading sold-out items:", error);
    // The screen keeps what it already shows when this fails.
    return NextResponse.json({ error: "Unavailable" }, { status: 503, headers: NO_STORE });
  }
}
