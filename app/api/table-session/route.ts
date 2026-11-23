// GET /api/table-session: what this browser may see. Names appear only here and only to a member of
// the session. A browser that is not admitted learns at most that a closed table can be resumed.
import type { NextRequest } from "next/server";
import { readBasket } from "@/lib/sessions/basket";
import { readResumeOffer } from "@/lib/sessions/resume";
import { readMemberView } from "@/lib/sessions/service";
import { readTableOrder } from "@/lib/sessions/table-order";
import { failed, reply, tableCookie } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const cookie = await tableCookie(request);
    const view = await readMemberView(cookie);
    if (view.state === "member") {
      const [basket, order] = await Promise.all([readBasket(cookie), readTableOrder(cookie)]);
      return reply({ ok: true, view, basket, order });
    }
    if (view.state === "none") return reply({ ok: true, view, resume: await readResumeOffer(cookie) });
    return reply({ ok: true, view });
  } catch (error) {
    return failed(error);
  }
}
