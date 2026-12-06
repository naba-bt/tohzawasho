// The checkout contract shared by single-table payment (#157) and, later, combined billing and discounts (#158, #159).
//
//   QUOTE        The server works out what a bill costs from the LIVE lines and the order's stored rates, never from
//                orders.total or a figure the browser sends, and gives it a fingerprint covering the order, the order's
//                CURRENT table, every billable dish (item, size, price, quantity, status), the charges and the discount
//                (applyDiscount below, #159: none unless the owner gave one). The owner confirms a payment against that
//                fingerprint.
//   CONFIRM      The server rebuilds the quote under the order's lock and refuses any material change, even if the total
//                is the same (a table move or a swapped dish forces a new review).
//   REQUEST ROW  checkout_requests holds the outcome of one browser request id: 'completed' (it links to its payment) or
//                'cancelled' (Abandon). A row is written once, final, in the same transaction as the payment, so a refused
//                attempt leaves no row and a retry of a completed one is answered from it.
//
// Everything here is filtered by business: there is no row-level security.

import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "@/lib/db";
import { chargesFor, toCents, CALC_POLICY_VERSION } from "@/lib/billing/money";
import { discountOrders, type CheckedDiscount } from "@/lib/billing/discount";
import type { Payment, PaymentMode, PaymentParticipant, SplitStrategy } from "@/lib/types/order";

type Db = Pick<PoolClient, "query">;

const round2 = (value: number) => Math.round(value * 100) / 100;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** A request id is made by the browser: one per checkout attempt. The table accepts 8 to 64 characters. */
export const isValidRequestId = (value: unknown): value is string =>
  typeof value === "string" && value.length >= 8 && value.length <= 64 && /^[A-Za-z0-9_-]+$/.test(value);

export type CheckoutQuote = {
  order_id: string;
  table_id: string | null;
  /** The bill before any discount. */
  subtotal: number;
  /** This order's share of the checkout discount (0 when there is none). */
  discount: number;
  /** What the owner entered (the whole discount, not this order's share); null when there is no discount. */
  discount_info: CheckedDiscount | null;
  gst_rate: number;
  service_charge_rate: number;
  gst: number;
  service_charge: number;
  /**
   * Packaging charged on a takeaway (0 for a table, and 0 when staff waived it). Its own figure: GST and the service charge
   * are worked out on the dishes only, and a discount does not touch it. Part of `total`.
   */
  packaging: number;
  /** What is due: the figure the payers must add up to. */
  total: number;
  calc_policy_version: number;
  /** Covers the order, its current table, the dishes with their prices, quantities and statuses, the charges and the discount. */
  fingerprint: string;
};

/**
 * The quote for one order, from its live billable lines (held and cancelled lines are not on the bill) and its stored
 * rates. Read under the order's lock when it matters (confirm); the screens call it without one to show the bill.
 * Returns null for an order that is not found in this business.
 */
export async function buildQuote(db: Db, businessId: string, orderId: string): Promise<(CheckoutQuote & { payment_status: string }) | null> {
  const { rows: orders } = await db.query<{ table_id: string | null; payment_status: string; gst_rate: number; service_charge_rate: number; packaging_waived: boolean }>(
    `SELECT table_id::text, payment_status, gst_rate::float8 AS gst_rate, service_charge_rate::float8 AS service_charge_rate, packaging_waived
       FROM public.orders WHERE id = $1 AND business_id = $2`,
    [orderId, businessId],
  );
  const order = orders[0];
  if (!order) return null;
  // Packaging (a takeaway only): the lines as they were chosen, unless staff waived it. Worked out from the lines, never
  // from orders.packaging_amount, like the dishes.
  const { rows: packagingRows } = order.packaging_waived
    ? { rows: [] as Array<{ name: string; unit_price: number; quantity: number }> }
    : await db.query<{ name: string; unit_price: number; quantity: number }>(
        `SELECT name, unit_price::float8 AS unit_price, quantity
           FROM public.order_packaging_lines WHERE order_id = $1 AND business_id = $2`,
        [orderId, businessId],
      );
  const packagingLines = packagingRows
    .map((l) => [l.name, toCents(l.unit_price), Number(l.quantity)] as const)
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const packagingCents = packagingLines.reduce((sum, l) => sum + l[1] * l[2], 0);
  const packaging = packagingCents / 100;
  const { rows: lines } = await db.query<{ menu_item_id: string | null; size_id: string | null; unit_price: number; quantity: number; status: string }>(
    `SELECT menu_item_id::text, size_id::text, unit_price::float8 AS unit_price, quantity, status
       FROM public.order_items
      WHERE order_id = $1 AND business_id = $2 AND status NOT IN ('held','cancelled')`,
    [orderId, businessId],
  );
  const canonicalLines = lines
    .map((l) => [l.menu_item_id ?? "", l.size_id ?? "", toCents(l.unit_price), Number(l.quantity), l.status] as const)
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const subtotalCents = canonicalLines.reduce((sum, l) => sum + l[2] * l[3], 0);
  const charges = chargesFor(subtotalCents / 100, order.gst_rate, order.service_charge_rate);
  const discount = 0; // a discount is applied on top of this quote by applyDiscount (billing 5/5, #159)
  const fingerprint = sha256(
    JSON.stringify({
      v: 1,
      order: orderId,
      table: order.table_id,
      lines: canonicalLines,
      subtotal: toCents(charges.subtotal),
      gst: toCents(charges.gst),
      service: toCents(charges.service_charge),
      gst_rate: order.gst_rate,
      service_rate: order.service_charge_rate,
      discount,
      // Added only when there is packaging, so the fingerprint of a bill without any is what it always was.
      ...(packagingCents > 0 ? { packaging: packagingLines } : {}),
    }),
  );
  return {
    order_id: orderId,
    table_id: order.table_id,
    payment_status: order.payment_status,
    subtotal: charges.subtotal,
    discount,
    discount_info: null,
    gst_rate: order.gst_rate,
    service_charge_rate: order.service_charge_rate,
    gst: charges.gst,
    service_charge: charges.service_charge,
    packaging,
    total: round2(charges.total - discount + packaging),
    calc_policy_version: CALC_POLICY_VERSION,
    fingerprint,
  };
}

export type DiscountApplied<Q> = { ok: true; quotes: Q[]; totalDiscount: number } | { ok: false; error: string };

/**
 * Put a checkout discount on the quotes of one or several orders (billing 5/5, #159). Pure: the discount is worked out once
 * on the combined subtotal and divided between the orders (lib/billing/discount.ts); each order's GST and service charge are
 * then worked out on ITS discounted subtotal at ITS stored rates, so the payable total is discounted subtotal + both
 * charges. Each quote keeps its subtotal (the bill before discount) and gets its share in `discount`.
 *
 * The fingerprint of a discounted quote covers the undiscounted one (the lines, the table, the rates) AND the discount that
 * was typed and this order's share, so any change to either needs a new review. A quote without a discount is returned as
 * it was, with its fingerprint untouched.
 */
export function applyDiscount<Q extends CheckoutQuote>(
  quotes: Q[],
  discount: CheckedDiscount | null,
  label: (quote: Q) => string,
): DiscountApplied<Q> {
  if (!discount) return { ok: true, quotes, totalDiscount: 0 };
  const worked = discountOrders(quotes.map((q) => ({ id: q.order_id, subtotal: q.subtotal })), discount);
  if (!worked.ok) {
    const blamed = worked.orderId ? quotes.find((q) => q.order_id === worked.orderId) : undefined;
    return { ok: false, error: blamed && quotes.length > 1 ? `${label(blamed)} would be left with nothing to pay. Enter a smaller discount` : worked.error };
  }
  const byId = new Map(worked.orders.map((o) => [o.id, o]));
  const discounted = quotes.map((q) => {
    const share = byId.get(q.order_id)!;
    const charges = chargesFor(share.discountedSubtotal, q.gst_rate, q.service_charge_rate);
    return {
      ...q,
      discount: share.discount,
      discount_info: discount,
      gst: charges.gst,
      service_charge: charges.service_charge,
      // The discount is on the dishes; packaging is added back on top of what is left.
      total: round2(charges.total + q.packaging),
      fingerprint: sha256(
        JSON.stringify({
          v: 1,
          base: q.fingerprint,
          discount: { type: discount.type, value: discount.value, reason: discount.reason },
          share: toCents(share.discount),
          gst: toCents(charges.gst),
          service: toCents(charges.service_charge),
        }),
      ),
    };
  });
  return { ok: true, quotes: discounted, totalDiscount: worked.totalDiscount };
}

/** Who paid what and how, ignoring the ids the dialog makes up: two attempts are "the same payment" when this matches. */
export const payerFingerprint = (participants: PaymentParticipant[] | null | undefined) =>
  JSON.stringify(
    (participants ?? [])
      .map((p) => [p.phone_number?.trim() ?? "", p.bank_name, p.bank_name === "Cash" ? null : (p.journal_number?.trim() ?? null), round2(Number(p.amount || 0))])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );

/** What a checkout request IS: its type, the orders, the quote the owner saw and the payer inputs. */
export const requestFingerprint = (input: {
  orderIds: string[];
  quoteFingerprint: string;
  paymentMode: PaymentMode;
  splitStrategy: SplitStrategy;
  participants: PaymentParticipant[];
  /** Defaults to a single-table checkout; a combined one (#158) is a different request even for the same orders. */
  type?: "single" | "combined";
  /** The discount that was typed (#159). Part of what a request IS: the same id with another discount is a different payment. */
  discount?: CheckedDiscount | null;
}) =>
  sha256(
    JSON.stringify({
      v: 1,
      type: input.type ?? "single",
      orders: [...input.orderIds].sort(),
      quote: input.quoteFingerprint,
      mode: input.paymentMode,
      strategy: input.splitStrategy,
      payers: payerFingerprint(input.participants),
      // Added only when there is a discount, so a request without one has the same fingerprint it always had.
      ...(input.discount ? { discount: { type: input.discount.type, value: input.discount.value, reason: input.discount.reason } } : {}),
    }),
  );

export type CheckoutRequestRow = {
  state: "completed" | "cancelled";
  checkout_type: string | null;
  request_fingerprint: string | null;
  payment_id: string | null;
  payment_group_id: string | null;
};

/** The recorded outcome of a request id in this business, or null when the server never recorded one. */
export async function findCheckoutRequest(db: Db, businessId: string, requestId: string): Promise<CheckoutRequestRow | null> {
  const { rows } = await db.query<CheckoutRequestRow>(
    `SELECT state, checkout_type, request_fingerprint, payment_id::text AS payment_id, payment_group_id::text AS payment_group_id
       FROM public.checkout_requests WHERE business_id = $1 AND request_id = $2`,
    [businessId, requestId],
  );
  return rows[0] ?? null;
}

/** Record that a request completed, in the payment's own transaction. False when the id already has a row (lost a race). */
export async function insertCompletedRequest(
  db: Db,
  input: { businessId: string; requestId: string; actorUserId: string; fingerprint: string; paymentId: string },
): Promise<boolean> {
  const { rowCount } = await db.query(
    `INSERT INTO public.checkout_requests (business_id, request_id, state, actor_user_id, checkout_type, request_fingerprint, payment_id)
     VALUES ($1, $2, 'completed', $3, 'single', $4, $5)
     ON CONFLICT (business_id, request_id) DO NOTHING`,
    [input.businessId, input.requestId, input.actorUserId, input.fingerprint, input.paymentId],
  );
  return rowCount === 1;
}

/** Record that a COMBINED request completed (billing 4/5, #158), in the group's own transaction. False when the id already has a row. */
export async function insertCompletedGroupRequest(
  db: Db,
  input: { businessId: string; requestId: string; actorUserId: string; fingerprint: string; groupId: string },
): Promise<boolean> {
  const { rowCount } = await db.query(
    `INSERT INTO public.checkout_requests (business_id, request_id, state, actor_user_id, checkout_type, request_fingerprint, payment_group_id)
     VALUES ($1, $2, 'completed', $3, 'combined', $4, $5)
     ON CONFLICT (business_id, request_id) DO NOTHING`,
    [input.businessId, input.requestId, input.actorUserId, input.fingerprint, input.groupId],
  );
  return rowCount === 1;
}

/**
 * The payment id a screen opens the receipt with. A single request has its own payment; a combined one has one payment
 * per table, and the receipt page shows the whole group from any of them, so the first (by time, then id) is used.
 */
async function receiptPaymentId(db: Db, businessId: string, row: CheckoutRequestRow): Promise<string | null> {
  if (row.payment_id) return row.payment_id;
  if (!row.payment_group_id) return null;
  const { rows } = await db.query<{ id: string }>(
    `SELECT id::text FROM public.payments WHERE payment_group_id = $1 AND business_id = $2 ORDER BY created_at, id LIMIT 1`,
    [row.payment_group_id, businessId],
  );
  return rows[0]?.id ?? null;
}

export type AbandonResult =
  | { ok: true; state: "cancelled" }
  | { ok: true; state: "completed"; paymentId: string | null; paymentGroupId: string | null }
  | { ok: false; error: string };

/**
 * Abandon a request id (owner only, own business): insert a 'cancelled' row for it, or return the row that is already
 * there unchanged. The unique key lets the payment or the cancellation win, never both. Abandon returns NO money: it only
 * makes the server refuse that id from now on, so a late original request charges nothing.
 */
export async function abandonCheckoutRequest(input: { businessId: string; requestId: string; actorUserId: string }): Promise<AbandonResult> {
  if (!isValidRequestId(input.requestId)) return { ok: false, error: "This checkout request is not valid. Reload the page." };
  await pool.query(
    `INSERT INTO public.checkout_requests (business_id, request_id, state, actor_user_id)
     VALUES ($1, $2, 'cancelled', $3)
     ON CONFLICT (business_id, request_id) DO NOTHING`,
    [input.businessId, input.requestId, input.actorUserId],
  );
  const row = await findCheckoutRequest(pool, input.businessId, input.requestId);
  if (!row) return { ok: false, error: "Could not record the answer. Try again." };
  if (row.state === "cancelled") return { ok: true, state: "cancelled" };
  return { ok: true, state: "completed", paymentId: await receiptPaymentId(pool, input.businessId, row), paymentGroupId: row.payment_group_id };
}

export type CheckoutLookup =
  | { state: "none" }
  | { state: "cancelled" }
  | { state: "completed"; paymentId: string | null; paymentGroupId: string | null };

/** What the server recorded for a request id: nothing yet, completed (with its payment) or cancelled. */
export async function lookupCheckoutRequest(businessId: string, requestId: string): Promise<CheckoutLookup> {
  const row = await findCheckoutRequest(pool, businessId, requestId);
  if (!row) return { state: "none" };
  if (row.state === "cancelled") return { state: "cancelled" };
  return { state: "completed", paymentId: await receiptPaymentId(pool, businessId, row), paymentGroupId: row.payment_group_id };
}

/** A payment row of this business by id (the recorded result of a completed request). */
export async function readPayment(db: Db, businessId: string, paymentId: string): Promise<Payment | null> {
  const { rows } = await db.query<Payment>(`SELECT * FROM public.payments WHERE id = $1 AND business_id = $2`, [paymentId, businessId]);
  return rows[0] ?? null;
}
