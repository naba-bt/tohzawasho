// What the owner can do about a table's tab and session (plan 7.4 and 7.5): write off an unpaid tab so
// the next party can order, and the "Nobody at this table?" undo after a first order.

import { withTransaction } from "@/lib/db";
import { cancelSessionLines } from "@/lib/orders/service";
import { audit, closeSession, lockAndReconcileTableOrders, writeOffEmptyTab } from "@/lib/sessions/service";
import { reconcileOrderForChange } from "@/lib/orders/service";

const BLOCK_HOURS = 24;
// How long after the first order is accepted the owner may still say "nobody is here" (plan 7.5).
export const NOBODY_THERE_MINUTES = 2;

export type WriteOffResult =
  | { ok: true; tabTotal: number }
  | { ok: false; reason: "not_found" | "not_open" | "busy" };

// The owner clears an unpaid tab: it becomes 'written_off' (shown as a loss, never as revenue). If a
// session is still open over it, that session closes too ('unpaid_walkout'). A tab with no live lines
// is written off as 'empty' at Nu. 0 instead of as a loss.
export async function writeOffTab(input: {
  businessId: string;
  userId: string;
  orderId: string;
}): Promise<WriteOffResult> {
  return withTransaction(async (db): Promise<WriteOffResult> => {
    // Lock the order first (the session comes after it, like payment), and bring it up to date with
    // anything the previous app version wrote before deciding what is on it.
    const found = await db.query<{ table_id: string; payment_status: string }>(
      `SELECT table_id, payment_status FROM public.orders WHERE id = $1 AND business_id = $2 FOR UPDATE`,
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

    // Close the open session first, so its members are cleared whatever else happens.
    const open = await db.query<{ id: string }>(
      `SELECT id FROM public.table_sessions WHERE table_id = $1 AND business_id = $2 AND status = 'open' FOR UPDATE`,
      [order.table_id, input.businessId],
    );
    for (const s of open.rows) await closeSession(db, s.id, "unpaid_walkout", { userId: input.userId });

    if (order.live_lines === 0) {
      await writeOffEmptyTab(db, input.businessId, order.table_id);
    } else {
      await db.query(
        `UPDATE public.orders
            SET payment_status = 'written_off', written_off_at = now(), written_off_by = $3,
                write_off_reason = 'owner', updated_at = now()
          WHERE id = $1 AND business_id = $2 AND payment_status = 'pending'`,
        [input.orderId, input.businessId, input.userId],
      );
    }
    return { ok: true, tabTotal: Number(order.total) };
  });
}

export type NobodyThereResult =
  | { ok: true; cancelledLines: number }
  | { ok: false; reason: "no_session" | "too_late" | "busy" };

// "Nobody at this table?" (plan 7.5): for two minutes after a table's first order was accepted, one
// tap cancels the lines that session sent, closes the session and blocks the captain's browser for a
// day. If nothing else is on the tab it is closed at Nu. 0 as written off ('empty').
export async function nobodyAtTable(input: {
  businessId: string;
  userId: string;
  tableId: string;
}): Promise<NobodyThereResult> {
  return withTransaction(async (db): Promise<NobodyThereResult> => {
    // order before session (payment locks them in that order too)
    const { reconciled } = await lockAndReconcileTableOrders(db, input.tableId);
    if (!reconciled) return { ok: false, reason: "busy" };
    const found = await db.query<{ id: string; captain_device_id: string | null; recent: boolean }>(
      `SELECT s.id, s.captain_device_id,
              (s.first_sent_at IS NOT NULL AND s.first_sent_at > now() - make_interval(mins => $3)) AS recent
         FROM public.table_sessions s
        WHERE s.table_id = $1 AND s.business_id = $2 AND s.status = 'open' FOR UPDATE`,
      [input.tableId, input.businessId, NOBODY_THERE_MINUTES],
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
    await writeOffEmptyTab(db, input.businessId, input.tableId);
    return { ok: true, cancelledLines: cancelled.cancelled };
  });
}
