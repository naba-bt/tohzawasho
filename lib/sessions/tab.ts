// What the owner can do about a table's tab and session (plan 7.4 and 7.5): write off an unpaid tab so
// the next party can order, cancel a group's order (the dishes not started), and the "Nobody at this table?" undo
// after a first order.

import { withTransaction } from "@/lib/db";
import { assertEntitled, type Entitlement } from "@/lib/auth/entitlement";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordTableEvent } from "@/lib/sessions/staff-audit";
import { cancelSessionLines, cancelUnstartedBillLines } from "@/lib/orders/service";
import { audit, billOfGroup, BILL_DISHES_SQL, closeSession, lockBill, lockSessionOrderFirst, NOBODY_THERE_MINUTES, writeOffEmptyBill } from "@/lib/sessions/service";
import { reconcileOrderForChange } from "@/lib/orders/service";

const BLOCK_HOURS = 24;
export { NOBODY_THERE_MINUTES };

export type WriteOffResult =
  // `empty`: nothing was left on the bill, so it was cleared at Nu. 0 (kept with the reason, not listed on Transactions)
  | { ok: true; tabTotal: number; empty: boolean }
  | { ok: false; reason: "not_found" | "not_open" | "busy" }
  // the bill is not the amount the owner was shown any more (a round came in, a dish was cancelled): nothing changed
  | { ok: false; reason: "bill_changed"; tabTotal: number };

// The owner clears an unpaid bill (Orders -> Tables, "Write off"): it becomes 'written_off' (shown as a loss on
// Transactions, never as revenue) and keeps what it held: the amount, the owner's reason and the dishes (migration 039).
// Its dishes stay on it as they were; the stations only show unpaid bills, so they leave the kitchen and bar screens.
// The group whose bill it is closes too ('unpaid_walkout'), and only that group (plan next-party 6.1): another group at
// the same table, with its own bill, keeps ordering. A bill with no live lines is cleared
// as 'empty' at Nu. 0 instead. `expectedTotal` is the amount the owner confirmed: a bill that differs is not touched.
export async function writeOffTab(input: {
  businessId: string;
  userId: string;
  orderId: string;
  note?: string | null;
  expectedTotal?: number;
  entitlement?: Entitlement;
  /** Who is writing it off, for the audit record written in this transaction. */
  audit: AuditContext;
}): Promise<WriteOffResult> {
  return withTransaction(async (db): Promise<WriteOffResult> => {
    await assertEntitled(db, input.entitlement, [input.orderId]);
    // Lock the order first (the session comes after it, like payment), and bring it up to date with
    // anything the previous app version wrote before deciding what is on it.
    const found = await db.query<{ table_id: string; payment_status: string }>(
      `SELECT table_id, payment_status FROM public.orders WHERE id = $1 AND business_id = $2 AND kind = 'table' FOR UPDATE`,
      [input.orderId, input.businessId],
    );
    if (!found.rows[0]) return { ok: false, reason: "not_found" };
    if (found.rows[0].payment_status !== "pending") return { ok: false, reason: "not_open" };
    if (await reconcileOrderForChange(db, input.businessId, input.orderId)) return { ok: false, reason: "busy" };
    const counted = await db.query<{ table_id: string; total: number; live_lines: number }>(
      `SELECT o.table_id, o.total,
              (SELECT count(*)::int FROM public.order_items i WHERE i.order_id = o.id AND i.status <> 'cancelled') AS live_lines
         FROM public.orders o WHERE o.id = $1 AND o.business_id = $2`,
      [input.orderId, input.businessId],
    );
    const order = counted.rows[0];
    if (input.expectedTotal !== undefined && Math.abs(Number(order.total) - input.expectedTotal) > 0.005) {
      return { ok: false, reason: "bill_changed", tabTotal: Number(order.total) };
    }

    // Close the bill's own group first, so its members are cleared whatever else happens: the group linked to this bill,
    // or an open group from before bills were linked when this is the only unpaid bill at its table (groupBill).
    const own = await db.query<{ id: string }>(
      `SELECT s.id FROM public.table_sessions s
        WHERE s.business_id = $2 AND s.status <> 'closed'
          AND (s.order_id = $1
               OR (s.order_id IS NULL AND s.status = 'open' AND s.table_id = $3
                   AND NOT EXISTS (SELECT 1 FROM public.orders o
                                    WHERE o.business_id = $2 AND o.table_id = $3 AND o.payment_status = 'pending' AND o.id <> $1)))
        ORDER BY s.id FOR UPDATE`,
      [input.orderId, input.businessId, order.table_id],
    );
    for (const s of own.rows) await closeSession(db, s.id, "unpaid_walkout", { userId: input.userId });

    if (order.live_lines === 0) {
      // Nothing to lose: cleared at Nu. 0 as 'empty' (not a transaction, D8). The owner's reason and name are still kept.
      // Nothing cleared: the bill could not be brought up to date just now. Say so, never "closed" (Hemanth, #167).
      if ((await writeOffEmptyBill(db, input.businessId, input.orderId, input.userId)) === 0) return { ok: false, reason: "busy" };
      await db.query(
        `UPDATE public.orders SET write_off_note = $3
          WHERE id = $1 AND business_id = $2 AND payment_status = 'written_off' AND write_off_reason = 'empty'`,
        [input.orderId, input.businessId, input.note ?? null],
      );
    } else {
      await db.query(
        `UPDATE public.orders o
            SET payment_status = 'written_off', written_off_at = now(), written_off_by = $3,
                write_off_reason = 'owner', written_off_amount = o.total, write_off_note = $4,
                write_off_dishes = ${BILL_DISHES_SQL}, updated_at = now()
          WHERE o.id = $1 AND o.business_id = $2 AND o.payment_status = 'pending'`,
        [input.orderId, input.businessId, input.userId, input.note ?? null],
      );
    }
    // The amount is what the bill held before it was cleared (an empty bill is cleared at Nu. 0, so nothing was lost).
    await recordTableEvent(db, input.audit, "session.write-off", { orderId: input.orderId }, {
      changes: { amount: { to: order.live_lines === 0 ? 0 : Number(order.total) } },
      detail: { note: input.note ?? null },
      target: { type: "table", id: order.table_id },
    });
    return { ok: true, tabTotal: Number(order.total), empty: order.live_lines === 0 };
  });
}

export type CancelOrderResult =
  // `cancelled`: lines taken off; `kept`: dishes (portions) that had been started and stay on the bill, and the bill's
  // total now; `closed`: nothing was left, so the group was closed and its empty bill cleared at Nu. 0
  | { ok: true; cancelled: number; kept: { dishes: number; total: number }; closed: boolean }
  // `changed`: the group's bill is not the one the owner was shown (another bill took its place)
  | { ok: false; reason: "no_session" | "busy" | "changed" };

// The owner's "Cancel order" on a phone group's card (plan next-party D33): the guests changed their mind, or left.
// Only the dishes nobody has started are cancelled; a dish being made, ready or served stays on the bill and is
// charged. Not charging it is the bill's own Write off (Orders -> Tables), with a reason, so this never writes money
// off and asks for none. When nothing is left on the bill, the group is closed (as the Reset closed it, which also ends
// its open waiter call) and the empty bill is cleared at Nu. 0, not listed as a loss. When something is left, the group
// stays open so the bill can be paid. Only that group and its own bill (plan next-party 6.1). What was started is
// decided here, under the locks, so a dish the kitchen started a moment before the tap simply stays on the bill.
export async function cancelGroupOrder(input: {
  businessId: string;
  userId: string;
  sessionId: string;
  /** The group's bill as the owner was shown it (null: none yet). */
  expectedOrderId: string | null;
  entitlement?: Entitlement;
  /** Who is cancelling, for the audit record written in this transaction. */
  audit: AuditContext;
}): Promise<CancelOrderResult> {
  return withTransaction(async (db): Promise<CancelOrderResult> => {
    await assertEntitled(db, input.entitlement);
    const locked = await lockSessionOrderFirst(db, input.sessionId);
    if (locked === "busy") return { ok: false, reason: "busy" };
    if (locked === "gone" || locked.business_id !== input.businessId || (locked.status !== "open" && locked.status !== "settling")) {
      return { ok: false, reason: "no_session" };
    }
    const bill = await billOfGroup(db, input.sessionId, locked);
    if (bill !== input.expectedOrderId) return { ok: false, reason: "changed" };
    let cancelled = 0;
    if (bill) {
      await assertEntitled(db, input.entitlement, [bill]); // now that the bill is known
      if (!(await lockBill(db, bill, { reconcile: true })).reconciled) return { ok: false, reason: "busy" };
      const done = await cancelUnstartedBillLines(db, { businessId: input.businessId, orderId: bill, cancelledBy: input.userId });
      if (!done.ok) return { ok: false, reason: "busy" };
      cancelled = done.cancelled;
    }
    const left = bill
      ? (
          await db.query<{ live: number; dishes: number; total: number }>(
            `SELECT count(i.id) FILTER (WHERE i.status <> 'cancelled')::int AS live,
                    coalesce(sum(i.quantity) FILTER (WHERE i.status IN ('preparing','ready','served')), 0)::int AS dishes,
                    o.total::float8 AS total
               FROM public.orders o
               LEFT JOIN public.order_items i ON i.order_id = o.id AND i.business_id = o.business_id
              WHERE o.id = $1 AND o.business_id = $2
              GROUP BY o.id, o.total`,
            [bill, input.businessId],
          )
        ).rows[0]
      : undefined;
    const live = left?.live ?? 0;
    await audit(db, {
      businessId: input.businessId,
      sessionId: input.sessionId,
      userId: input.userId,
      kind: "order_cancelled",
      detail: { orderId: bill, cancelled, kept: left?.dishes ?? 0 },
    });
    let closed = false;
    if (live === 0) {
      // The empty bill is cleared BEFORE the group is closed: if it cannot be cleared just now, the group stays open and the
      // owner taps again (nothing is left to cancel, so the next tap only closes). A closed group with an empty unpaid bill
      // would have no card left to retry from.
      if (bill && (await writeOffEmptyBill(db, input.businessId, bill, input.userId)) === 0) return { ok: false, reason: "busy" };
      closed = await closeSession(db, input.sessionId, "owner_reset", { userId: input.userId });
    }
    await recordTableEvent(db, input.audit, "order.cancel", { sessionId: input.sessionId }, bill ? { target: { type: "order", id: bill } } : {});
    return { ok: true, cancelled, kept: { dishes: left?.dishes ?? 0, total: live === 0 ? 0 : Number(left?.total ?? 0) }, closed };
  });
}

export type NobodyThereResult =
  | { ok: true; cancelledLines: number }
  | { ok: false; reason: "no_session" | "too_late" | "busy" };

// "Nobody at this table?" (plan 7.5): for two minutes after a table's first order was accepted, one
// tap cancels the lines that session sent, closes the session and blocks the captain's browser for a
// day. If nothing else is on the group's bill it is closed at Nu. 0 as written off ('empty'). Only that group and its
// bill (plan next-party 6.1): another group at the table is left alone.
export async function nobodyAtTable(input: {
  businessId: string;
  userId: string;
  tableId: string;
  entitlement?: Entitlement;
  /** Who is taking the order back, for the audit record written in this transaction. */
  audit: AuditContext;
}): Promise<NobodyThereResult> {
  return withTransaction(async (db): Promise<NobodyThereResult> => {
    await assertEntitled(db, input.entitlement);
    // The group ordering at this table (one at most: the index of 017 until PR 5 lets a paying group stay beside it).
    const ordering = await db.query<{ id: string }>(
      `SELECT id FROM public.table_sessions WHERE table_id = $1 AND business_id = $2 AND status = 'open'`,
      [input.tableId, input.businessId],
    );
    if (!ordering.rows[0]) return { ok: false, reason: "no_session" };
    // its bill before the session (payment locks them in that order too), then brought up to date
    const locked = await lockSessionOrderFirst(db, ordering.rows[0].id);
    if (locked === "busy") return { ok: false, reason: "busy" };
    if (locked === "gone" || locked.table_id !== input.tableId || locked.status !== "open") return { ok: false, reason: "no_session" };
    const bill = await billOfGroup(db, ordering.rows[0].id, locked);
    if (bill) await assertEntitled(db, input.entitlement, [bill]); // now that the bill is known
    if (bill && !(await lockBill(db, bill, { reconcile: true })).reconciled) return { ok: false, reason: "busy" };
    const found = await db.query<{ id: string; captain_device_id: string | null; recent: boolean }>(
      `SELECT s.id, s.captain_device_id,
              (s.first_sent_at IS NOT NULL AND s.first_sent_at > now() - make_interval(mins => $2)) AS recent
         FROM public.table_sessions s
        WHERE s.id = $1 AND s.status = 'open' FOR UPDATE`,
      [ordering.rows[0].id, NOBODY_THERE_MINUTES],
    );
    const session = found.rows[0];
    if (!session) return { ok: false, reason: "no_session" };
    if (!session.recent) return { ok: false, reason: "too_late" };

    const cancelled = await cancelSessionLines(db, { businessId: input.businessId, sessionId: session.id, reason: "nobody_there" });
    if (!cancelled.ok) return { ok: false, reason: "busy" };

    if (session.captain_device_id) {
      await db.query(
        `UPDATE public.table_session_devices SET blocked_until = now() + make_interval(hours => $2) WHERE id = $1`,
        [session.captain_device_id, BLOCK_HOURS],
      );
    }
    await audit(db, { businessId: input.businessId, sessionId: session.id, userId: input.userId, kind: "nobody_there", detail: { cancelled: cancelled.cancelled } });
    await closeSession(db, session.id, "nobody_there", { userId: input.userId });
    await writeOffEmptyBill(db, input.businessId, bill);
    await recordTableEvent(db, input.audit, "session.table.empty", { tableId: input.tableId });
    return { ok: true, cancelledLines: cancelled.cancelled };
  });
}
