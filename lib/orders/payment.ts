// Taking payment for an order (audit F07, issue #102; checkout requests, billing 3/5, issue #157).
//
// Everything happens in ONE transaction under the order's row lock, so it all commits or none of it does, and
// nothing can change the order between the checks and the write:
//   1. lock the order,
//   2. look up the request id FIRST: a request that already completed is answered from its recorded payment (a double
//      click, a retry after a lost answer or a reload ends on the same receipt, never "already paid"); the same id with
//      different contents, or an abandoned id, is refused,
//   3. bring the order up to date with anything the previous app version wrote, refuse if it is not open, if a large
//      order is waiting for the owner's answer, if a dish is still waiting, being made or ready, or if the bill is not the
//      quote the owner's dialog was shown (any material change needs a new review, even at the same total),
//   4. insert the payment WITH its snapshot, mark the order completed (the existing trigger then closes the table's
//      session) and write the completed request row, all in this transaction.
// A refused attempt writes no request row (no claim row is inserted early), so it leaves nothing behind. If the request
// row cannot be inserted because the id already has one (Abandon or another attempt won), the whole payment rolls back
// and the answer comes from the row that is there.
//
// An order that is already paid and gets a NEW request id (another device, cleared storage) never gets a second payment:
// an identical attempt returns the existing payment (no new row: a payment is the result of at most one request), any
// other is refused. A payment row left beside an unpaid order by the earlier, step-by-step code is finished by the same
// attempt instead of blocking every retry; it gets a completed request row and keeps no snapshot (it is not a new
// payment, and payments are never rewritten).

import { pool, withTransaction } from "@/lib/db";
import { assertEntitled, type Entitlement } from "@/lib/auth/entitlement";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordAudit } from "@/lib/audit/record";
import { lockOrderRow, reconcileOrderForChange } from "@/lib/orders/service";
import { lockOpenDayShared } from "@/lib/day/service";
import { payerProblem, splitProblem, type BillableLine } from "@/lib/orders/split-validation";
import { parseDiscountInput, type CheckedDiscount } from "@/lib/billing/discount";
import { checkoutDiscountsEnabled } from "@/lib/billing/switches";
import {
  applyDiscount,
  buildQuote,
  findCheckoutRequest,
  insertCompletedRequest,
  isValidRequestId,
  payerFingerprint,
  readPayment,
  requestFingerprint,
  type CheckoutRequestRow,
} from "@/lib/orders/checkout";
import { largeOrderBlock } from "@/lib/sessions/checkout-block";
import type { Payment, PaymentMode, PaymentParticipant, SplitStrategy } from "@/lib/types/order";

const MONEY_TOLERANCE = 0.01;
const round2 = (value: number) => Math.round(value * 100) / 100;
const money = (value: number) => `Nu. ${round2(value).toFixed(2)}`;

export type PaymentFailure = {
  ok: false;
  error: string;
  code?: "not_found" | "not_pending" | "unserved" | "changed" | "busy" | "different" | "invalid" | "reload" | "cancelled" | "large_order" | "disabled";
};

export type RecordedPayment = { ok: true; payment: Payment; alreadyRecorded: boolean };

type PaymentInput = {
  businessId: string;
  /** The owner who confirmed it (recorded on the request row). */
  actorUserId: string;
  orderId: string;
  /** One per checkout attempt, made by the browser. Missing or malformed: the tab is stale and is asked to reload. */
  requestId: string | null | undefined;
  /** The fingerprint of the quote the owner reviewed (CheckoutQuote.fingerprint). */
  quoteFingerprint: string | null | undefined;
  paymentMode: PaymentMode;
  splitStrategy: SplitStrategy;
  participants: PaymentParticipant[];
  // The summary columns kept on the payment row for quick scans.
  header: { phone_number: string | null; journal_number: string | null; bank_name: string | null };
  /** What the caller was let through on, checked again inside the transaction (lib/auth/entitlement.ts). */
  entitlement?: Entitlement;
  /** A checkout discount as the browser sent it (billing 5/5, #159): checked here, never trusted. Absent or null = none. */
  discount?: unknown;
  /** The permission a discount needs (payment:discount), checked again inside the transaction when there is a discount. */
  discountEntitlement?: Entitlement;
  /** Who is taking the payment. Required: the payment and its audit record commit together (docs/plans/audit-logging.md, section 7). */
  audit: AuditContext;
};

const samePayment = (existing: Payment, input: PaymentInput, orderTotal: number) =>
  Math.abs(round2(Number(existing.total_amount)) - round2(orderTotal)) <= MONEY_TOLERANCE &&
  existing.payment_mode === input.paymentMode &&
  payerFingerprint(existing.participants_json) === payerFingerprint(input.participants);

// Thrown inside the transaction when the request row could not be inserted: the whole payment rolls back.
class RequestRace extends Error {}

const RELOAD: PaymentFailure = {
  ok: false,
  code: "reload",
  error: "This page is out of date. Reload it and start the payment again.",
};

// The answer for a request id that already has a recorded outcome.
async function answerFromRecorded(
  db: Parameters<typeof readPayment>[0],
  businessId: string,
  row: CheckoutRequestRow,
  fingerprint: string,
): Promise<RecordedPayment | PaymentFailure> {
  if (row.state === "cancelled") {
    return { ok: false, code: "cancelled", error: "This payment was abandoned. Start a new checkout." };
  }
  if (row.request_fingerprint !== fingerprint || !row.payment_id) {
    return { ok: false, code: "different", error: "This request was already used for a different payment. Reload the page and start again." };
  }
  const payment = await readPayment(db, businessId, row.payment_id);
  if (!payment) return { ok: false, code: "not_found", error: "The recorded payment could not be found" };
  return { ok: true, payment, alreadyRecorded: true };
}

export async function recordOrderPayment(input: PaymentInput): Promise<RecordedPayment | PaymentFailure> {
  // What can be checked from the request alone, before the order is touched.
  if (!isValidRequestId(input.requestId) || !input.quoteFingerprint) return RELOAD;
  const requestId = input.requestId;
  const quoteFingerprint = input.quoteFingerprint;
  const badPayers = payerProblem(input.paymentMode, input.splitStrategy, input.participants);
  if (badPayers) return { ok: false, code: "invalid", error: badPayers };
  // A discount, if any: checked strictly from the request alone (the amount of each table is worked out under the lock).
  let discount: CheckedDiscount | null = null;
  if (input.discount !== undefined && input.discount !== null) {
    const parsed = parseDiscountInput(input.discount);
    if (!parsed.ok) return { ok: false, code: "invalid", error: parsed.error };
    discount = parsed.discount;
  }
  const fingerprint = requestFingerprint({
    orderIds: [input.orderId],
    quoteFingerprint,
    paymentMode: input.paymentMode,
    splitStrategy: input.splitStrategy,
    participants: input.participants,
    discount,
  });
  try {
    return await withTransaction(async (client): Promise<RecordedPayment | PaymentFailure> => {
      // The grant (if this person acts on one) is checked again where the money moves, before anything is locked. A discount
      // needs its own permission (payment:discount), checked here too.
      await assertEntitled(client, input.entitlement, [input.orderId]);
      if (discount) await assertEntitled(client, input.discountEntitlement, [input.orderId]);
      // Lock first, then look the request up, then prepare the order: the legacy sync inside the preparation can refuse
      // an order, and that must never turn a retry of a completed payment into an error.
      if (!(await lockOrderRow(client, input.businessId, input.orderId))) {
        return { ok: false, code: "not_found", error: "Order not found" };
      }
      // The business day (plan 4.4): after the order lock, the settings row shared, so a close that is running waits for this
      // payment and a payment that waited for a close is stamped after it (created_at below is clock_timestamp()).
      await lockOpenDayShared(client, input.businessId);
      const recorded = await findCheckoutRequest(client, input.businessId, requestId);
      if (recorded) return answerFromRecorded(client, input.businessId, recorded, fingerprint);

      // Only NEW discounted checkouts need the switch: a recorded one was answered above, and receipts and reports always work.
      if (discount && !checkoutDiscountsEnabled()) {
        return { ok: false, code: "disabled", error: "Discounts are switched off. Take the payment without a discount." };
      }

      const refused = await reconcileOrderForChange(client, input.businessId, input.orderId);
      if (refused) {
        return refused.code === "not_found"
          ? { ok: false, code: "not_found", error: "Order not found" }
          : { ok: false, code: "changed", error: refused.error };
      }

      // The bill as it is now, from the live lines and the stored rates: never from orders.total or the browser.
      const undiscounted = await buildQuote(client, input.businessId, input.orderId);
      if (!undiscounted) return { ok: false, code: "not_found", error: "Order not found" };
      // With a discount: its share, GST and service charge on the discounted subtotal, and a fingerprint that covers it.
      const applied = applyDiscount([undiscounted], discount, () => "This bill");
      if (!applied.ok) return { ok: false, code: "invalid", error: applied.error };
      const quote = applied.quotes[0];
      const orderTotal = quote.total;
      // The table's name, for the record of the payment.
      const { rows: tableRows } = await client.query<{ table_number: string | null; kind: string }>(
        `SELECT t.table_number, o.kind
           FROM public.orders o LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
          WHERE o.id = $1 AND o.business_id = $2`,
        [input.orderId, input.businessId],
      );
      const tableNumber = tableRows[0]?.table_number ?? null;
      // A takeaway may be paid before it is made: it stays open (in the kitchen's and the bar's queues) until the last dish is
      // served, and is finished then (migration 059 does it when the last dish is served after the payment).
      const isTakeaway = tableRows[0]?.kind === "takeaway";
      const recordLabel = isTakeaway ? "a takeaway" : tableNumber ? `Table ${tableNumber}` : "a bill";
      const { rows: existing } = await client.query<Payment>(
        `SELECT * FROM public.payments WHERE order_id = $1 AND business_id = $2`,
        [input.orderId, input.businessId],
      );
      // A row of a combined payment is never "this order's earlier single payment": a single-table attempt (a retry, or
      // a cash payer paying again) must not match it, or money could be collected twice.
      if (existing[0]?.payment_group_id) {
        return { ok: false, code: "not_pending", error: "This order was paid together with other tables" };
      }
      const already = existing[0] ?? null;

      if (quote.payment_status === "completed") {
        // A new request id for an order that is already paid (another device, cleared storage): never a second payment.
        if (already && samePayment(already, input, orderTotal)) return { ok: true, payment: already, alreadyRecorded: true };
        return {
          ok: false,
          code: "not_pending",
          error: already ? "A different payment is already recorded for this order" : "Payment already completed",
        };
      }
      // A takeaway paid up front is still open (pending) while its dishes are made, but it is paid: a second attempt is
      // answered like one for a finished order, never a second payment.
      if (already && isTakeaway && quote.payment_status === "pending") {
        if (samePayment(already, input, orderTotal)) return { ok: true, payment: already, alreadyRecorded: true };
        return { ok: false, code: "not_pending", error: "A different payment is already recorded for this order" };
      }
      // Only an open (pending) order can be paid. Any other state, such as a written-off tab, is refused rather
      // than quietly turned into "completed".
      if (quote.payment_status !== "pending") {
        return { ok: false, code: "not_pending", error: "This order is not open for payment" };
      }

      // A large order waiting for the owner's answer: paying would close the session and throw its dishes away. Checked
      // after the order lock (guest sends take the order lock first, then the session), and only what Requests shows.
      const block = await largeOrderBlock(client, input.businessId, input.orderId);
      if (block.blocked) {
        return {
          ok: false,
          code: "large_order",
          error: `A large order at table ${block.tableNumber} is waiting for your answer. Answer it in Requests first, then take the payment.`,
        };
      }

      // A dish that has not been served is still the kitchen's or the bar's work, and a completed order drops out
      // of their queues. Dishes that were cancelled or held back are not on the bill.
      const { rows: waiting } = await client.query<{ portions: number }>(
        `SELECT coalesce(sum(quantity), 0)::int AS portions FROM public.order_items
          WHERE order_id = $1 AND business_id = $2 AND status IN ('pending','preparing','ready')`,
        [input.orderId, input.businessId],
      );
      const unserved = waiting[0]?.portions ?? 0;
      if (unserved > 0 && !isTakeaway) {
        return {
          ok: false,
          code: "unserved",
          error: `${unserved} item${unserved === 1 ? "" : "s"} not served yet. Serve ${unserved === 1 ? "it" : "them"} first, then take the payment.`,
        };
      }

      // The owner confirmed one exact bill. Any material change since (a table move, a swapped dish, a price, a status)
      // needs a new review, even when the total is the same.
      if (quote.fingerprint !== quoteFingerprint) {
        return {
          ok: false,
          code: "changed",
          error: "The bill changed since you reviewed it. Close this window and check the bill again.",
        };
      }

      const paidTotal = round2(input.participants.reduce((sum, p) => sum + Number(p.amount || 0), 0));
      if (Math.abs(paidTotal - orderTotal) > MONEY_TOLERANCE) {
        return {
          ok: false,
          code: "changed",
          error: `The bill is ${money(orderTotal)} now, not ${money(paidTotal)}. Close this window and check the bill again.`,
        };
      }

      // The split itself: the payers' items and amounts must follow from this bill, as it is now.
      const { rows: lines } = await client.query<BillableLine>(
        `SELECT menu_item_id::text, size_id::text, unit_price::float8 AS unit_price, quantity FROM public.order_items
          WHERE order_id = $1 AND business_id = $2 AND status NOT IN ('held','cancelled')`,
        [input.orderId, input.businessId],
      );
      // A split by item gives out dishes; packaging belongs to no dish. An equal or percentage split, or one payment, is fine.
      if (quote.packaging > 0 && input.paymentMode === "split_bill" && input.splitStrategy === "by_item") {
        return { ok: false, code: "invalid", error: "This bill has packaging, so it cannot be split by item. Split it equally or by percentage, or take one payment." };
      }
      const badSplit = splitProblem({
        paymentMode: input.paymentMode,
        splitStrategy: input.splitStrategy,
        participants: input.participants,
        orderTotal,
        lines,
      });
      if (badSplit) return { ok: false, code: "invalid", error: badSplit };

      let payment: Payment;
      if (already) {
        // Left by the earlier code, which saved the payment first and the order second. Only the same payment finishes it,
        // and it keeps no snapshot, so a discount cannot be put on it.
        if (discount) {
          return { ok: false, code: "invalid", error: "This order has a payment on record from an older version, so a discount cannot be added. Finish it without one." };
        }
        if (!samePayment(already, input, orderTotal)) {
          return { ok: false, code: "different", error: "A different payment is already recorded for this order" };
        }
        payment = already;
      } else {
        // The snapshot: how this amount was worked out, saved with the payment (the database holds net due equal to the
        // money received, and the charges plus the subtotal equal to the net due).
        // GST and service charge were worked out on the subtotal AFTER the discount: that is their saved base. The discount's
        // own columns (kind, what was typed, reason, who) are set together or not at all.
        const chargeBase = round2(quote.subtotal - quote.discount);
        const inserted = await client.query<Payment>(
          `INSERT INTO public.payments
             (order_id, business_id, payment_mode, split_strategy, total_amount, participant_count,
              participants_json, phone_number, journal_number, bank_name,
              calc_policy_version, subtotal_before_discount, discount_amount, gst_base, service_charge_base,
              gst_amount, service_charge_amount, net_due,
              discount_type, discount_entered_value, discount_reason, discount_by, packaging_amount, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10,
                   $11, $12, $13, $14, $15, $16, $17, $18,
                   $19, $20, $21, $22, $23, clock_timestamp())
           RETURNING *`,
          [
            input.orderId,
            input.businessId,
            input.paymentMode,
            input.splitStrategy,
            orderTotal,
            input.participants.length,
            JSON.stringify(input.participants),
            input.header.phone_number,
            input.header.journal_number,
            input.header.bank_name,
            quote.calc_policy_version,
            quote.subtotal,
            quote.discount,
            chargeBase,
            chargeBase,
            quote.gst,
            quote.service_charge,
            orderTotal,
            discount?.type ?? null,
            discount?.value ?? null,
            discount?.reason ?? null,
            discount ? input.actorUserId : null,
            // NULL, not 0, when there is none: a payment without packaging is written exactly as it always was.
            quote.packaging > 0 ? quote.packaging : null,
          ],
        );
        payment = inserted.rows[0];
      }

      // A table's bill is closed by its payment (every dish was served first). A takeaway is closed by it only when nothing is
      // left to serve; paid earlier, it stays open and is finished when its last dish is served.
      const done = await client.query(
        `UPDATE public.orders o SET payment_status = 'completed', updated_at = now()
          WHERE o.id = $1 AND o.business_id = $2 AND o.payment_status = 'pending'
            AND ($3::boolean = false OR NOT EXISTS (
                  SELECT 1 FROM public.order_items i
                   WHERE i.order_id = o.id AND i.business_id = o.business_id AND i.status IN ('pending','preparing','ready')))`,
        [input.orderId, input.businessId, isTakeaway],
      );
      // Cannot happen under the lock; if it ever did, throwing rolls the payment row back with it.
      if (done.rowCount !== 1 && !(isTakeaway && unserved > 0)) throw new Error("The order could not be marked paid");

      // The record of the payment, in the same transaction: if it cannot be written, the payment is not taken.
      const methods = new Set(input.participants.map((p) => p.bank_name));
      await recordAudit(client, input.audit, {
        action: "payment.record",
        target: { type: "payment", id: payment.id, label: recordLabel },
        changes: {
          amount: { from: null, to: orderTotal },
          method: { from: null, to: methods.size === 1 ? [...methods][0] : "mixed" },
          payment_mode: { from: null, to: input.paymentMode },
          split_strategy: { from: null, to: input.splitStrategy },
        },
        detail: { table: tableNumber ?? "", order_id: input.orderId },
      });
      // A discount is its own record, in the same transaction: who gave how much off, and why.
      if (discount && !already) {
        await recordAudit(client, input.audit, {
          action: "payment.discount.apply",
          target: { type: "payment", id: payment.id, label: recordLabel },
          changes: { amount: { from: null, to: quote.discount } },
          detail: { reason: discount.reason },
        });
      }

      // The request row is written LAST, in this same transaction. If the id already has a row (Abandon or another
      // attempt won), the whole payment rolls back, the record of it with it, and the answer comes from the row that is there.
      const wrote = await insertCompletedRequest(client, {
        businessId: input.businessId,
        requestId,
        actorUserId: input.actorUserId,
        fingerprint,
        paymentId: payment.id,
      });
      if (!wrote) throw new RequestRace();

      return { ok: true, payment, alreadyRecorded: already !== null };
    });
  } catch (error) {
    if (error instanceof RequestRace) {
      const row = await findCheckoutRequest(pool, input.businessId, requestId);
      if (row) return answerFromRecorded(pool, input.businessId, row, fingerprint);
      return { ok: false, code: "busy", error: "This payment is being recorded. Please try again." };
    }
    if ((error as { code?: string } | null)?.code === "55P03") {
      return { ok: false, code: "busy", error: "This order is being changed by someone else. Please try again." };
    }
    throw error;
  }
}
