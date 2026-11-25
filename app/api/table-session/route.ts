// GET /api/table-session: what this browser may see. Names appear only here and only to a member of
// the session. A browser that is not admitted learns at most that a closed table can be resumed.
import type { NextRequest } from "next/server";
import { readBasket } from "@/lib/sessions/basket";
import { readResumeOffer } from "@/lib/sessions/resume";
import { readMemberView } from "@/lib/sessions/service";
import { readTableOrder } from "@/lib/sessions/table-order";
import { failed, findTableCookie, movedTable, reply } from "@/lib/sessions/http";
import { TABLE_COOKIE } from "@/lib/sessions/token";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const found = await findTableCookie(request);
    const cookie = found?.token;
    const scope = request.headers.get("X-Table-Id") ?? request.nextUrl.searchParams.get("tableId") ?? undefined;
    // Staff moved this phone's party to another table. The old table's page says where the party is now (and hands
    // the phone its cookie for that table); only for a phone that really is part of that party.
    if (!found) {
      const moved = await movedTable(request);
      if (moved) return reply({ ok: true, view: { state: "moved", tableNumber: moved.tableNumber, tableToken: moved.tableToken } }, 200, moved.cookieToken, moved.tableId);
    }
    // The party's cookie was found under the name of the table it left: name it for this table from now on.
    const renamed = found && scope && found.name !== TABLE_COOKIE && found.name.toLowerCase() !== `${TABLE_COOKIE}_${scope}`.toLowerCase() ? found.token : undefined;
    const view = await readMemberView(cookie);
    if (view.state === "member") {
      const [basket, order] = await Promise.all([readBasket(cookie), readTableOrder(cookie)]);
      return reply({ ok: true, view, basket, order }, 200, renamed, scope);
    }
    if (view.state === "none") return reply({ ok: true, view, resume: await readResumeOffer(cookie) });
    return reply({ ok: true, view });
  } catch (error) {
    return failed(error);
  }
}
