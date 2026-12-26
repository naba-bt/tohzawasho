// lib/orders/settle.ts
// The bills that were open when a restaurant moved to Basic (docs/plans/subscription-plans.md, 6.6). Payments are part of Premium,
// so for some days the owner can still settle exactly these: take the payment, write the bill off, close the table.
import type { AuditContext } from "@/lib/audit/context";
import { assertEntitled, type Entitlement } from "@/lib/auth/entitlement";
import { pool, withTransaction } from "@/lib/db";
import { reconcileOrderForChange, recordLineChange, refreshOrder } from "@/lib/orders/service";
import { settleEnds } from "@/lib/plans/state";
import { currentPlanAccess, readPlanAccess } from "@/lib/plans/subscription";
import type { OrderItemDetail } from "@/lib/types/order";

export interface OpenBill {
  orderId: string;
  takeaway: boolean;
  /** Null for a takeaway, which has the guest's name instead. */
  tableNumber: string | null;
  customerName: string | null;
  openedAt: string;
  total: number;
  items: OrderItemDetail[];
}

/** Guests who scanned the table's code and are still there, without a bill. */
export interface OpenVisit {
  sessionId: string;
  tableId: string;
  tableNumber: string;
  openedAt: string;
}

export interface OpenBills {
  /** The first moment they can no longer be settled. An ISO time. */
  until: string;
  bills: OpenBill[];
  visits: OpenVisit[];
}

const isoOf = (value: string | Date): string => new Date(value).toISOString();

/** Null when the restaurant has not just moved to Basic, or has nothing left to settle. */
export async function readOpenBills(businessId: string): Promise<OpenBills | null> {
  const { settleBefore } = await currentPlanAccess(businessId);
  if (settleBefore === null) return null;
  const [bills, visits] = await Promise.all([
    // Those at a table with their own bill are not in the second list: settling the bill ends their visit too. A visit from before bills
    // were linked to it has none written down; its bill is the table's.
    // A takeaway that is paid stays open until its last dish is served: there is nothing left to settle on it.
    pool.query<Omit<OpenBill, "openedAt"> & { openedAt: string | Date }>(
      `SELECT o.id AS "orderId", o.kind = 'takeaway' AS takeaway, t.table_number AS "tableNumber", o.customer_name AS "customerName",
              o.created_at AS "openedAt", o.total::float8 AS total, o.items
         FROM public.orders o LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
        WHERE o.business_id = $1 AND o.payment_status = 'pending' AND o.created_at < $2
          AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.order_id = o.id)
        ORDER BY o.created_at, o.id`,
      [businessId, settleBefore],
    ),
    pool.query<Omit<OpenVisit, "openedAt"> & { openedAt: string | Date }>(
      `SELECT s.id AS "sessionId", s.table_id AS "tableId", t.table_number AS "tableNumber", s.opened_at AS "openedAt"
         FROM public.table_sessions s JOIN public.restaurant_tables t ON t.id = s.table_id
        WHERE s.business_id = $1 AND s.status IN ('draft', 'awaiting_staff', 'open') AND s.opened_at < $2 AND NOT public.table_session_expired(s)
          AND NOT EXISTS (SELECT 1 FROM public.orders o
                           WHERE o.business_id = s.business_id AND o.payment_status = 'pending' AND o.created_at < $2
                             AND (o.id = s.order_id OR (s.order_id IS NULL AND s.status = 'open' AND o.table_id = s.table_id)))
        ORDER BY s.opened_at, s.id`,
      [businessId, settleBefore],
    ),
  ]);
  if (bills.rows.length + visits.rows.length === 0) return null;
  return {
    until: settleEnds(settleBefore).toISOString(),
    bills: bills.rows.map((bill) => ({ ...bill, openedAt: isoOf(bill.openedAt) })),
    visits: visits.rows.map((visit) => ({ ...visit, openedAt: isoOf(visit.openedAt) })),
  };
}

export type ServedToSettle = { ok: true; items: OrderItemDetail[]; total: number } | { ok: false; error: string };

/**
 * Marks every dish of such a bill as served. A bill is only paid once its dishes are served, and on Basic there is no Orders page and no
 * kitchen screen left to say so: without this, a bill with one forgotten dish could never be paid.
 * It is on the record by itself: the payment that should follow may never come.
 */
export async function serveToSettle(input: { businessId: string; orderId: string; entitlement: Entitlement; audit: AuditContext }): Promise<ServedToSettle> {
  return withTransaction(async (db): Promise<ServedToSettle> => {
    await assertEntitled(db, input.entitlement, [input.orderId]);
    // Only for those bills: on Premium the dishes are served from Orders, where the kitchen sees it.
    if ((await readPlanAccess(input.businessId, db)).settleBefore === null) return { ok: false, error: "This bill is settled on the Orders page" };
    const refused = await reconcileOrderForChange(db, input.businessId, input.orderId);
    if (refused) return { ok: false, error: refused.error };
    const { rows } = await db.query<{ payment_status: string }>(`SELECT payment_status FROM public.orders WHERE id = $1`, [input.orderId]);
    if (rows[0].payment_status !== "pending") return { ok: false, error: "This bill has been settled already" };
    const { rows: marked } = await db.query<{ id: string }>(
      `UPDATE public.order_items SET status = 'served', served_at = now()
        WHERE business_id = $1 AND order_id = $2 AND status IN ('pending', 'preparing', 'ready')
        RETURNING id`,
      [input.businessId, input.orderId],
    );
    if (marked.length > 0) await recordLineChange(db, input.audit, "order.settle.serve", input.orderId, marked.map((line) => line.id));
    const order = await refreshOrder(db, input.businessId, input.orderId);
    return { ok: true, items: order.items, total: Number(order.total) };
  });
}
