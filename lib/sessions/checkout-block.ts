// A large order that is still waiting for the owner's answer blocks checkout of ITS bill (billing 3/5, issue #157).
//
// Why: closing a table's session cancels its pending request and deletes its list, so taking payment while the request is
// open would silently throw the dishes away. The owner answers in Requests first; accepted dishes must be served before
// payment.
//
// It blocks ONLY what Requests shows (listLargeOrderCards, lib/sessions/rounds.ts): a `large_order` request that is
// `pending`, not expired, on an OPEN, unexpired session. An expired request can still say `pending`, so the status alone
// would block on something the owner cannot see. With several bills at one table (migration 044) the request belongs to
// the group's own bill: the session's `order_id`, or, for a session from before bills were linked, the table's single
// pending bill (the same pick listLargeOrderCards makes), so a request for another bill never blocks this one.
//
// Call it AFTER locking the order. Guest sends and large-order decisions lock the order first and the session second, and
// this only reads, so it keeps that order: no lock is taken here.

import type { PoolClient } from "pg";

export type LargeOrderBlock = { blocked: false } | { blocked: true; tableNumber: string };

export async function largeOrderBlock(db: Pick<PoolClient, "query">, businessId: string, orderId: string): Promise<LargeOrderBlock> {
  const { rows } = await db.query<{ table_number: string | null }>(
    `SELECT coalesce(t.table_number, '?') AS table_number
       FROM public.orders o
       JOIN public.table_sessions s ON s.business_id = o.business_id AND s.table_id = o.table_id AND s.status = 'open'
       JOIN public.table_access_requests r ON r.session_id = s.id AND r.business_id = o.business_id
       LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
      WHERE o.id = $1 AND o.business_id = $2 AND o.payment_status = 'pending'
        AND r.kind = 'large_order' AND r.status = 'pending' AND r.expires_at > now()
        AND NOT public.table_session_expired(s)
        AND (s.order_id = o.id
             OR (s.order_id IS NULL
                 AND (SELECT count(*) FROM public.orders c
                       WHERE c.business_id = o.business_id AND c.table_id = o.table_id AND c.payment_status = 'pending') = 1))
      LIMIT 1`,
    [orderId, businessId],
  );
  return rows[0] ? { blocked: true, tableNumber: rows[0].table_number ?? "?" } : { blocked: false };
}
