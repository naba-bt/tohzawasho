// Taking payment for an order (audit F07, issue #102).
//
// Everything happens in ONE transaction under the order's row lock, so it all commits or none of it does, and
// nothing can change the order between the checks and the write:
//   1. lock the order (and bring it up to date with anything the previous app version wrote),
//   2. refuse if it is not open, if a dish is still waiting, being made or ready, or if the bill is not the amount
//      the owner's dialog was worked out for,
//   3. insert the payment, mark the order completed (the existing trigger then closes the table's session).
// A second attempt for a payment that is already recorded gets that payment back instead of an error, so a
// double click or a retry after a lost answer ends on the same receipt. An attempt that is not the same payment
// is refused. A payment row left beside an unpaid order by the earlier, step-by-step code is finished by the
// same attempt instead of blocking every retry.

import { withTransaction } from "@/lib/db";
import { assertEntitled, type Entitlement } from "@/lib/auth/entitlement";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordAudit } from "@/lib/audit/record";
import { reconcileOrderForChange } from "@/lib/orders/service";
import { payerProblem, splitProblem, type BillableLine } from "@/lib/orders/split-validation";
import type { Payment, PaymentMode, PaymentParticipant, SplitStrategy } from "@/lib/types/order";

const MONEY_TOLERANCE = 0.01;
const round2 = (value: number) => Math.round(value * 100) / 100;
const money = (value: number) => `Nu. ${round2(value).toFixed(2)}`;

export type PaymentFailure = { ok: false; error: string; code?: "not_found" | "not_pending" | "unserved" | "changed" | "busy" | "different" | "invalid" };

export type RecordedPayment = { ok: true; payment: Payment; alreadyRecorded: boolean };

type PaymentInput = {
  businessId: string;
  orderId: string;
  paymentMode: PaymentMode;
  splitStrategy: SplitStrategy;
  participants: PaymentParticipant[];
  // The summary columns kept on the payment row for quick scans.
  header: { phone_number: string | null; journal_number: string | null; bank_name: string | null };
  /** What the caller was let through on, checked again inside the transaction (lib/auth/entitlement.ts). */
  entitlement?: Entitlement;
  /** Who is taking the payment. Required: the payment and its audit record commit together (docs/plans/audit-logging.md, section 7). */
  audit: AuditContext;
};

// Who paid what and how, ignoring the ids the dialog makes up: two attempts are "the same payment" when this matches.
const fingerprint = (participants: PaymentParticipant[] | null | undefined) =>
  JSON.stringify(
    (participants ?? [])
      .map((p) => [p.phone_number?.trim() ?? "", p.bank_name, p.bank_name === "Cash" ? null : (p.journal_number?.trim() ?? null), round2(Number(p.amount || 0))])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );

const samePayment = (existing: Payment, input: PaymentInput, orderTotal: number) =>
  Math.abs(round2(Number(existing.total_amount)) - round2(orderTotal)) <= MONEY_TOLERANCE &&
  existing.payment_mode === input.paymentMode &&
  fingerprint(existing.participants_json) === fingerprint(input.participants);

export async function recordOrderPayment(input: PaymentInput): Promise<RecordedPayment | PaymentFailure> {
  // What can be checked from the request alone, before the order is touched.
  const badPayers = payerProblem(input.paymentMode, input.splitStrategy, input.participants);
  if (badPayers) return { ok: false, code: "invalid", error: badPayers };
  try {
    return await withTransaction(async (client): Promise<RecordedPayment | PaymentFailure> => {
      await assertEntitled(client, input.entitlement);
      const refused = await reconcileOrderForChange(client, input.businessId, input.orderId);
      if (refused) {
        return refused.code === "not_found"
          ? { ok: false, code: "not_found", error: "Order not found" }
          : { ok: false, code: "changed", error: refused.error };
      }

      const { rows: orders } = await client.query<{ payment_status: string; total: number; table_number: string | null }>(
        `SELECT o.payment_status, o.total, t.table_number
           FROM public.orders o LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
          WHERE o.id = $1 AND o.business_id = $2`,
        [input.orderId, input.businessId],
      );
      const order = orders[0];
      const orderTotal = round2(Number(order.total || 0));
      const { rows: existing } = await client.query<Payment>(
        `SELECT * FROM public.payments WHERE order_id = $1 AND business_id = $2`,
        [input.orderId, input.businessId],
      );
      const already = existing[0] ?? null;

      if (order.payment_status === "completed") {
        if (already && samePayment(already, input, orderTotal)) return { ok: true, payment: already, alreadyRecorded: true };
        return {
          ok: false,
          code: "not_pending",
          error: already ? "A different payment is already recorded for this order" : "Payment already completed",
        };
      }
      // Only an open (pending) order can be paid. Any other state, such as a written-off tab, is refused rather
      // than quietly turned into "completed".
      if (order.payment_status !== "pending") {
        return { ok: false, code: "not_pending", error: "This order is not open for payment" };
      }

      // A dish that has not been served is still the kitchen's or the bar's work, and a completed order drops out
      // of their queues. Dishes that were cancelled or held back are not on the bill.
      const { rows: waiting } = await client.query<{ portions: number }>(
        `SELECT coalesce(sum(quantity), 0)::int AS portions FROM public.order_items
          WHERE order_id = $1 AND business_id = $2 AND status IN ('pending','preparing','ready')`,
        [input.orderId, input.businessId],
      );
      const unserved = waiting[0]?.portions ?? 0;
      if (unserved > 0) {
        return {
          ok: false,
          code: "unserved",
          error: `${unserved} item${unserved === 1 ? "" : "s"} not served yet. Serve ${unserved === 1 ? "it" : "them"} first, then take the payment.`,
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
        // Left by the earlier code, which saved the payment first and the order second. Only the same payment finishes it.
        if (!samePayment(already, input, orderTotal)) {
          return { ok: false, code: "different", error: "A different payment is already recorded for this order" };
        }
        payment = already;
      } else {
        const inserted = await client.query<Payment>(
          `INSERT INTO public.payments
             (order_id, business_id, payment_mode, split_strategy, total_amount, participant_count,
              participants_json, phone_number, journal_number, bank_name)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)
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
          ],
        );
        payment = inserted.rows[0];
      }

      const done = await client.query(
        `UPDATE public.orders SET payment_status = 'completed', updated_at = now()
          WHERE id = $1 AND business_id = $2 AND payment_status = 'pending'`,
        [input.orderId, input.businessId],
      );
      // Cannot happen under the lock; if it ever did, throwing rolls the payment row back with it.
      if (done.rowCount !== 1) throw new Error("The order could not be marked paid");

      // The record of the payment, in the same transaction: if it cannot be written, the payment is not taken.
      const methods = new Set(input.participants.map((p) => p.bank_name));
      await recordAudit(client, input.audit, {
        action: "payment.record",
        target: { type: "payment", id: payment.id, label: order.table_number ? `Table ${order.table_number}` : "a bill" },
        changes: {
          amount: { from: null, to: orderTotal },
          method: { from: null, to: methods.size === 1 ? [...methods][0] : "mixed" },
          payment_mode: { from: null, to: input.paymentMode },
          split_strategy: { from: null, to: input.splitStrategy },
        },
        detail: { table: order.table_number ?? "", order_id: input.orderId },
      });

      return { ok: true, payment, alreadyRecorded: already !== null };
    });
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "55P03") {
      return { ok: false, code: "busy", error: "This order is being changed by someone else. Please try again." };
    }
    throw error;
  }
}
