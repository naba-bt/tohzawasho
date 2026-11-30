// GET /api/table-session: what this browser may see. Names appear only here and only to a member of
// the session. A browser that is not admitted learns at most that a closed table can be resumed, and which other
// tables of the same restaurant its own cookies still have an order at.
import type { NextRequest } from "next/server";
import { readBasket } from "@/lib/sessions/basket";
import { readElsewhere } from "@/lib/sessions/elsewhere";
import { readResumeOffer } from "@/lib/sessions/resume";
import { readMemberView } from "@/lib/sessions/service";
import { readTableOrder } from "@/lib/sessions/table-order";
import { failed, findTableCookie, isAnotherTablesCookie, movedTable, otherTableCookies, reply, uuid } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const found = await findTableCookie(request);
    const cookie = found?.token;
    const scope = request.headers.get("X-Table-Id") ?? request.nextUrl.searchParams.get("tableId") ?? undefined;
    // Staff moved this phone's party to another table. The old table's page says where the party is now (and hands
    // the phone its cookie for that table); only for a phone that really is part of that party. Asked also when what
    // the phone has at this table is over: an earlier visit must not hide where its party is now.
    if (!found?.live) {
      const moved = await movedTable(request);
      if (moved) return reply({ ok: true, view: { state: "moved", tableNumber: moved.tableNumber, tableToken: moved.tableToken } }, 200, moved.cookieToken, moved.tableId);
    }
    // The party's cookie was found under the name of the table it left: name it for this table from now on.
    const renamed = found && scope && isAnotherTablesCookie(found.name, scope) ? found.token : undefined;
    const view = await readMemberView(cookie);
    if (view.state === "member") {
      const [basket, order] = await Promise.all([readBasket(cookie), readTableOrder(cookie)]);
      return reply({ ok: true, view, basket, order }, 200, renamed, scope);
    }
    if (view.state === "none") {
      // A phone with no place at this table: does it have an order at another one? Only a nudge (audit F19).
      const elsewhere = scope && uuid.safeParse(scope).success ? await readElsewhere(otherTableCookies(request, scope), scope) : [];
      return reply({ ok: true, view, resume: await readResumeOffer(cookie), elsewhere });
    }
    return reply({ ok: true, view });
  } catch (error) {
    return failed(error);
  }
}
