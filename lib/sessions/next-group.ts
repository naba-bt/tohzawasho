// The next group at a table (plan next-party 3.2, 3.3 and D1 to D31, PR 5). A table can hold several groups, each with
// its own bill: one ORDERING (open), at most one STARTING (draft or awaiting the owner's Accept), and any number that
// have stopped ordering and are PAYING (settling). This file holds the rules that move a group between those states and
// the question the phone is asked:
//
//   groupAllServed   "has the group before us finished eating?" The phone learns only yes or no.
//   seatNextGroup    the owner's "Seat the next group": an ordering group stops ordering and pays its own bill.
//   settleGroup      the same change, inside the caller's transaction (also when the next group's first order is accepted,
//                    and when the owner seats a phone that asked to join as a new group).
//   dishesNotServed  what is still being made for a group, for the owner's confirmation (D13).
//
// A settling group keeps its phones (they read the bill, read only) and its bill; it ends when the bill is paid or
// written off (migration 044), when the table's QR is replaced, or after session_idle_minutes. Nothing it still has
// waiting (a large order, someone asking to join) goes ahead.

import { assertEntitled, type Entitlement } from "@/lib/auth/entitlement";
import { withTransaction } from "@/lib/db";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordTableEvent } from "@/lib/sessions/staff-audit";
import { audit, billOfGroup, lockSessionOrderFirst, returnRowsToList, type Db } from "@/lib/sessions/service";

type GroupRow = { id: string; business_id: string; table_id: string; status: string; order_id: string | null };

export type DishNotServed = { item_name: string; size_name: string; quantity: number };

/**
 * Has this ORDERING group finished eating (plan 3.2)? Decided on the server, from the group's own bill, at the moment
 * the new phone asks:
 *  - its bill has at least one served dish;
 *  - no dish on it is waiting, being made, ready or held for the owner;
 *  - the group has no request waiting (its first order, a large order);
 *  - its shared list ("Our order") is empty.
 * A group with no bill yet (its first order is waiting) has not finished anything.
 */
export async function groupAllServed(db: Db, group: GroupRow): Promise<boolean> {
  if (group.status !== "open") return false;
  const bill = await billOfGroup(db, group.id, group);
  if (!bill) return false;
  const { rows } = await db.query<{ served: number; unfinished: number; waiting_requests: number; list_rows: number }>(
    `SELECT
       (SELECT coalesce(sum(i.quantity), 0)::int FROM public.order_items i
         WHERE i.order_id = $1 AND i.business_id = $2 AND i.status = 'served') AS served,
       (SELECT coalesce(sum(i.quantity), 0)::int FROM public.order_items i
         WHERE i.order_id = $1 AND i.business_id = $2 AND i.status IN ('held','pending','preparing','ready')) AS unfinished,
       (SELECT count(*)::int FROM public.table_access_requests r
         WHERE r.session_id = $3 AND r.kind IN ('first_order','large_order') AND r.status = 'pending' AND r.expires_at > now()) AS waiting_requests,
       (SELECT count(*)::int FROM public.basket_items b
         WHERE b.session_id = $3 AND b.consumed_by_submission_id IS NULL) AS list_rows`,
    [bill, group.business_id, group.id],
  );
  const r = rows[0];
  return r.served > 0 && r.unfinished === 0 && r.waiting_requests === 0 && r.list_rows === 0;
}

/** The dishes of this bill that are not served yet (waiting, being made, ready), in portions, for the D13 sentence. */
export async function dishesNotServed(db: Db, businessId: string, orderId: string | null): Promise<DishNotServed[]> {
  if (!orderId) return [];
  const { rows } = await db.query<DishNotServed>(
    `SELECT i.item_name, i.size_name, sum(i.quantity)::int AS quantity
       FROM public.order_items i
      WHERE i.order_id = $1 AND i.business_id = $2 AND i.status IN ('pending','preparing','ready')
      GROUP BY i.item_name, i.size_name
      ORDER BY min(i.seq)`,
    [orderId, businessId],
  );
  return rows;
}

/**
 * An ordering (open) group stops ordering and pays its own bill: its status becomes 'settling'. The caller holds the
 * group's locks (lockSessionOrderFirst). What the group still has waiting does not go ahead: a large order is withdrawn
 * and its dishes go back to the list (the phone cannot send any more, but the list is read only too), and someone asking
 * to join is let go. The dishes already on the bill, including those being made, are untouched. Returns false when the
 * group was not ordering.
 */
export async function settleGroup(db: Db, sessionId: string, actor: { userId?: string | null } = {}): Promise<boolean> {
  const settled = await db.query<{ business_id: string }>(
    `UPDATE public.table_sessions
        SET status = 'settling', last_activity_at = now()
      WHERE id = $1 AND status = 'open'
      RETURNING business_id`,
    [sessionId],
  );
  if (!settled.rows[0]) return false;
  const large = await db.query<{ submission_id: string | null }>(
    `UPDATE public.table_access_requests SET status = 'cancelled', decided_at = now()
      WHERE session_id = $1 AND kind = 'large_order' AND status = 'pending'
      RETURNING submission_id`,
    [sessionId],
  );
  for (const { submission_id } of large.rows) {
    if (!submission_id) continue;
    await returnRowsToList(db, sessionId, submission_id);
    await db.query(`UPDATE public.order_submissions SET status = 'cancelled', decided_at = now() WHERE id = $1 AND status = 'held'`, [submission_id]);
  }
  await db.query(
    `UPDATE public.table_access_requests SET status = 'cancelled', decided_at = now()
      WHERE session_id = $1 AND kind = 'join' AND status = 'pending'`,
    [sessionId],
  );
  await audit(db, { businessId: settled.rows[0].business_id, sessionId, userId: actor.userId, kind: "settled" });
  return true;
}

/**
 * Is moving this bill to that table refused (plan next-party 3.4)? Only when the bill's own group is ORDERING by phone and
 * the target table already has a group ordering: a table holds one ordering group (migration 044). Moving a bill that no
 * group holds, or whose group is paying, is always allowed: its group (if any) goes with it, and nothing at the target is
 * touched.
 */
export async function billMoveBlocked(db: Db, businessId: string, orderId: string, targetTableId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `SELECT 1
      WHERE EXISTS (SELECT 1 FROM public.table_sessions m WHERE m.business_id = $1 AND m.order_id = $2 AND m.status = 'open')
        AND EXISTS (SELECT 1 FROM public.table_sessions t WHERE t.business_id = $1 AND t.table_id = $3 AND t.status = 'open')`,
    [businessId, orderId, targetTableId],
  );
  return (rowCount ?? 0) > 0;
}

export type SeatNextGroupResult =
  | { ok: true; notServed: DishNotServed[] }
  // not_found: no such group in this restaurant; not_ordering: it is starting, paying or closed; changed: the bill is
  // not the one the owner was shown; busy: the bill could not be locked just now
  | { ok: false; reason: "not_found" | "not_ordering" | "changed" | "busy" };

/**
 * The owner's "Seat the next group" on a group's card (plan 3.3, D28). The group stops ordering from its phones and pays
 * its own bill at the counter; the next group that scans starts a new order with no join question. The bill is bound to
 * what the owner was shown (`expectedOrderId`): another bill in its place changes nothing.
 */
export async function seatNextGroup(input: {
  businessId: string;
  userId: string;
  sessionId: string;
  /** The group's bill as the owner was shown it (null: none yet). */
  expectedOrderId: string | null;
  /** Who is deciding, for the audit record written in this transaction. */
  audit: AuditContext;
  /** What the owner screen was let through on; checked again inside the transaction, like every other owner action. */
  entitlement?: Entitlement;
}): Promise<SeatNextGroupResult> {
  return withTransaction(async (db): Promise<SeatNextGroupResult> => {
    await assertEntitled(db, input.entitlement);
    const locked = await lockSessionOrderFirst(db, input.sessionId);
    if (locked === "busy") return { ok: false, reason: "busy" };
    if (locked === "gone" || locked.business_id !== input.businessId) return { ok: false, reason: "not_found" };
    if (locked.status !== "open") return { ok: false, reason: "not_ordering" };
    const bill = await billOfGroup(db, input.sessionId, locked);
    if (bill !== input.expectedOrderId) return { ok: false, reason: "changed" };
    if (bill) await assertEntitled(db, input.entitlement, [bill]); // now that the bill is known
    const notServed = await dishesNotServed(db, input.businessId, bill);
    if (!(await settleGroup(db, input.sessionId, { userId: input.userId }))) return { ok: false, reason: "not_ordering" };
    await recordTableEvent(db, input.audit, "session.next-group.seat", { sessionId: input.sessionId });
    return { ok: true, notServed };
  });
}
