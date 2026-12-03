// The rates a group's next send is billed at (plan 7.x, audit F06). A group whose bill is open keeps the rates that bill
// was opened with (the order is billed at its own stored rates, so a change to the restaurant's rates never reprices a
// bill that is running); a group without one starts at the restaurant's current rates. By the group's OWN bill
// (groupBill), never "the table's unpaid bill", which at a table with two groups would be someone else's (plan
// next-party 6.1).
//
// One function for both the send (under the order's lock, so the answer is the one the lines are about to be billed
// with) and the quote the phone shows before sending, so the two cannot disagree.

import type { Db } from "@/lib/sessions/service";

export type Rates = { gst: number; service: number };

// `orderId`: the group's bill, or null for a group with none yet (the restaurant's rates).
// `lock`: also hold the restaurant's row (FOR SHARE) until the transaction ends, so a group with no bill yet, which a
// send opens at the restaurant's rates, is billed at the rates that were just read. A bill's own rates cannot move: the
// send holds its order. Not used by the quote shown to the phone, which reads outside any transaction.
export async function ratesFor(db: Db, businessId: string, orderId: string | null, lock = false): Promise<Rates> {
  const { rows } = await db.query<{ gst_rate: number; service_charge_rate: number }>(
    `SELECT coalesce(o.gst_rate, bi.gst_rate) AS gst_rate,
            coalesce(o.service_charge_rate, bi.service_charge_rate) AS service_charge_rate
       FROM public.business_information bi
       LEFT JOIN public.orders o ON o.id = $2 AND o.business_id = bi.id AND o.payment_status = 'pending'
      WHERE bi.id = $1${lock ? " FOR SHARE OF bi" : ""}`,
    [businessId, orderId],
  );
  return { gst: Number(rows[0]?.gst_rate ?? 0), service: Number(rows[0]?.service_charge_rate ?? 0) };
}
