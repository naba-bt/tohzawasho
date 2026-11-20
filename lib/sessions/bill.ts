// Asking for the bill (plan 7.4, 8.1, 14.5; migration 030): a member of an open table tells the owner "we would
// like the bill", or takes the request back. It is one timestamp on the session and nothing else: it never
// changes the bill, never closes the table and never completes a payment (paying closes the session, as before).
//
// The two rules that belong to it are in the database (030): setting it announces it to the owner (the screen,
// the alarm, push), and any new line on the table's order clears it ("ordering more cancels the request").
//
// Allowed while ordering is paused: asking for the bill is never new work for the kitchen, and a table must
// always be able to pay.

import { withTransaction } from "@/lib/db";
import { audit, resolveMember } from "@/lib/sessions/service";

// A table asking, taking back and asking again must not ring the owner over and over.
export const BILL_COOLDOWN_SECONDS = 60;

export type BillResult =
  | { ok: true; requested: boolean }
  | { ok: false; reason: "not_a_member" | "not_open" | "nothing_to_bill" | "too_fast" };

export async function setBillRequest(input: { cookieToken: string | undefined; request: boolean }): Promise<BillResult> {
  return withTransaction(async (db): Promise<BillResult> => {
    const member = await resolveMember(db, input.cookieToken);
    if (!member) return { ok: false, reason: "not_a_member" };
    // A draft has no order and nothing to pay; a table waiting for the owner has not been confirmed yet.
    if (member.session.status !== "open") return { ok: false, reason: "not_open" };
    const { businessId, id: sessionId } = member.session;

    if (!input.request) {
      await db.query(
        `UPDATE public.table_sessions SET bill_requested_at = NULL, last_activity_at = now()
          WHERE id = $1 AND bill_requested_at IS NOT NULL`,
        [sessionId],
      );
      await audit(db, { businessId, sessionId, deviceId: member.device.id, kind: "bill_withdrawn" });
      return { ok: true, requested: false };
    }

    // There must be something on the tab: an order whose every line was cancelled has nothing to bring a bill for.
    const live = await db.query(
      `SELECT 1 FROM public.table_sessions s
         JOIN public.order_items i ON i.order_id = s.order_id AND i.business_id = s.business_id
        WHERE s.id = $1 AND i.status <> 'cancelled' LIMIT 1`,
      [sessionId],
    );
    if (live.rows.length === 0) return { ok: false, reason: "nothing_to_bill" };

    // Already asked: the same request stands, with its own time, and nobody is announced twice.
    const already = await db.query(`SELECT 1 FROM public.table_sessions WHERE id = $1 AND bill_requested_at IS NOT NULL`, [sessionId]);
    if (already.rows.length > 0) return { ok: true, requested: true };

    const recent = await db.query(
      `SELECT 1 FROM public.table_session_events
        WHERE session_id = $1 AND kind = 'bill_requested' AND created_at > now() - make_interval(secs => $2) LIMIT 1`,
      [sessionId, BILL_COOLDOWN_SECONDS],
    );
    if (recent.rows.length > 0) return { ok: false, reason: "too_fast" };

    await db.query(
      `UPDATE public.table_sessions SET bill_requested_at = now(), last_activity_at = now() WHERE id = $1`,
      [sessionId],
    );
    await audit(db, { businessId, sessionId, deviceId: member.device.id, kind: "bill_requested" });
    return { ok: true, requested: true };
  });
}
