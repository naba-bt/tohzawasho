// GET /api/table-session: what this browser may see. Names appear only here and only to a member of
// the session. A browser that is not admitted learns at most that a closed table can be resumed, and which other
// tables of the same restaurant its own cookies still have an order at.
import type { NextRequest } from "next/server";
import { readBasket } from "@/lib/sessions/basket";
import { readElsewhere } from "@/lib/sessions/elsewhere";
import { readResumeOffer } from "@/lib/sessions/resume";
import { readMemberView } from "@/lib/sessions/service";
import { readTableOrder } from "@/lib/sessions/table-order";
import { readRecordedVisit } from "@/lib/sessions/visit";
import { failed, findTableCookie, isAnotherTablesCookie, movedTable, otherTableCookies, reply, uuid } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const scope = request.headers.get("X-Table-Id") ?? request.nextUrl.searchParams.get("tableId") ?? undefined;
    // The tab's own visit is over (plan next-party 3.8): it leaves for the restaurant's menu, so nothing else at the
    // table is read for it, whatever the cookie (shared by every tab of the browser) says now.
    // If that check itself fails, the read goes on as if the tab had recorded nothing: the next read asks again, and
    // one failed check must not fail a read the rest of the flow could answer (review of #170).
    const recordedVisit = await readRecordedVisit(request.headers.get("X-Visit-Id"), scope).catch((error) => {
      console.error("Error reading the tab's recorded visit:", error);
      return null;
    });
    if (recordedVisit) return reply({ ok: true, view: { state: "none" }, recordedVisit });
    const found = await findTableCookie(request);
    const cookie = found?.token;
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
