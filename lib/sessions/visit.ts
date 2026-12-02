// When a visit ends, the phones leave the table (docs/plans/next-party-and-write-offs.md, 3.8; PR 7).
//
// A table's link is printed on the table and never changes, so a browser tab left open after the group paid would
// otherwise still be "at" the table: opened again at home, Add would start a new order there. Each tab records the
// visit it was in (the session id, in its own sessionStorage) and sends it with every read of the table; this answers
// whether THAT visit is over. The cookie plays no part: it is shared by every tab of the browser, so it cannot tell an
// old tab from a fresh scan (a fresh scan has no recorded visit and is a new visitor, as before).

import { pool } from "@/lib/db";
import type { CloseReason } from "@/lib/sessions/service";

// The closes after which the group is gone. Not "idle" (the group may still be sitting there and can ask to continue
// its tab), "draft_ended" or "empty_timeout" (nothing was served), or "declined" (the group gets its list back).
export const VISIT_ENDING_REASONS: readonly CloseReason[] = [
  "paid", // the normal end
  "unpaid_walkout", // the owner wrote the bill off
  "owner_reset", // Cancel and write off
  "owner_closed", // the owner's Close: it signs every phone out of the table
  "table_replaced", // the QR was replaced or the table archived: the old link belongs to no table
  "nobody_there", // nobody was there
];

export type RecordedVisitAnswer = { ended: true; businessId: string; tableNumber: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether the visit a tab recorded is over, for the table whose page the tab is on. Only a visit of the same restaurant
 * is answered, and the answer says nothing the address does not already show (the restaurant to send the tab to, and
 * the table number); it is the same for anyone who sends that visit id. Closed sessions are kept, so there is no time
 * window: a tab reopened days later still leaves.
 */
export async function readRecordedVisit(visitId: string | null | undefined, scopeTableId: string | null | undefined): Promise<RecordedVisitAnswer | null> {
  if (!visitId || !scopeTableId || !UUID.test(visitId) || !UUID.test(scopeTableId)) return null;
  const { rows } = await pool.query<{ business_id: string; table_number: string }>(
    `SELECT s.business_id, coalesce(t.table_number, '?') AS table_number
       FROM public.table_sessions s
       JOIN public.restaurant_tables here ON here.id = $2 AND here.business_id = s.business_id
       LEFT JOIN public.restaurant_tables t ON t.id = s.table_id
      WHERE s.id = $1 AND s.status = 'closed' AND s.close_reason = ANY($3::text[])`,
    [visitId, scopeTableId, VISIT_ENDING_REASONS],
  );
  const row = rows[0];
  return row ? { ended: true, businessId: row.business_id, tableNumber: row.table_number } : null;
}
