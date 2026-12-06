"use server";

import { requirePermission } from "@/lib/auth/roles";
import { auditContextFrom } from "@/lib/audit/context";
import { recordAudit } from "@/lib/audit/record";
import { diffChanges, hasChanges } from "@/lib/audit/diff";
import { assertEntitled, EntitlementLost, type Entitlement } from "@/lib/auth/entitlement";
import { withTransaction } from "@/lib/db";
import { recordOrderPayment } from "@/lib/orders/payment";
import {
  hasCombineCandidate,
  listCombineOptions,
  MAX_COMBINED_TABLES,
  MIN_COMBINED_TABLES,
  normaliseOrderIds,
  readCombinedReview,
  recordCombinedPayment,
  updateGroupPayer,
  type CombinedTableView,
} from "@/lib/orders/combined-payment";
import { can } from "@/lib/auth/permissions";
import { checkoutDiscountsEnabled, combinedBillingEnabled } from "@/lib/billing/switches";
import { parseDiscountInput, type CheckedDiscount } from "@/lib/billing/discount";
import {
  abandonCheckoutRequest,
  applyDiscount,
  buildQuote,
  isValidRequestId,
  lookupCheckoutRequest,
  type AbandonResult,
  type CheckoutLookup,
  type CheckoutQuote,
} from "@/lib/orders/checkout";
import { pool } from "@/lib/db";
import { payerProblem } from "@/lib/orders/split-validation";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
import { hasSnapshot } from "@/lib/billing/payment-figures";
import { readGroupReceipt } from "@/lib/billing/group-receipt";
import {
  Payment,
  PaymentParticipant,
  ReceiptData,
  ReceiptGroupTable,
  RecordCombinedPaymentDTO,
  RecordPaymentDTO,
  type TransactionEntry,
} from "@/lib/types/order";
import { readGroupsByIds, readPaymentsByIds, readTransactionsPage, readWriteOffsByIds } from "@/lib/orders/transactions";
import {
  buildPaidByLines,
  computeReceiptTotals,
  normalizeReceiptItems,
  snapshotReceiptTotals,
} from "@/lib/utils/receipt";
import { mergeReceiptLines } from "@/lib/utils/group-lines";
import type { TransactionsType } from "@/lib/utils/transactions-query";
import { revalidatePath, revalidateTag } from "next/cache";
import { userError } from "@/lib/audit/user-error";


function round2(value: number) {
  return Math.round(value * 100) / 100;
}

// The rows of a combined payment (payment_group_id set) cannot be edited one by one: the payer details are the whole
// payment's, and the group-wide edit is updateCombinedPayer (#158).
const GROUPED_PAYMENT_NOT_EDITABLE =
  "This payment was taken for several tables together, so it cannot be edited here.";

function sanitizeParticipantArray(
  participants: RecordPaymentDTO["participants"],
): PaymentParticipant[] {
  return participants.map((participant, index) => ({
    participant_id:
      participant.participant_id?.trim() ||
      `participant-${index + 1}-${Date.now().toString(36)}`,
    person_index: participant.person_index || index + 1,
    phone_number: (participant.phone_number ?? "").trim(),
    journal_number:
      participant.bank_name === "Cash"
        ? null
        : (participant.journal_number?.trim() ?? null),
    bank_name: participant.bank_name,
    amount: round2(Number(participant.amount || 0)),
    percentage:
      participant.percentage === undefined
        ? null
        : round2(Number(participant.percentage || 0)),
    selected_items: (participant.selected_items || [])
      .filter((item) => item.quantity > 0)
      .map((item) => ({
        selection_id: item.selection_id,
        menu_item_id: item.menu_item_id,
        size_id: item.size_id,
        item_name: item.item_name,
        size_name: item.size_name,
        unit_price: round2(Number(item.unit_price || 0)),
        quantity: Number(item.quantity || 0),
        subtotal: round2(Number(item.subtotal || 0)),
      })),
  }));
}

function inferHeaderFromParticipants(participants: PaymentParticipant[]) {
  const firstParticipant = participants[0];
  const allSameMethod = participants.every(
    (p) => p.bank_name === firstParticipant.bank_name,
  );

  return {
    phone_number: firstParticipant?.phone_number || null,
    journal_number:
      participants.length === 1
        ? (firstParticipant?.journal_number ?? null)
        : null,
    bank_name: allSameMethod ? (firstParticipant?.bank_name ?? null) : null,
  };
}

function invalidateAnalyticsCache(businessId: string) {
  revalidateTag(`revenue-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`menu-item-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`peak-hours-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`item-combinations-analytics-${businessId}`, { expire: 0 });
}

function invalidateOrderTablesCache(businessId: string) {
  revalidateTag(`order-tables-${businessId}`, { expire: 0 });
}

// ---------------------------------------------------------------------------
// Record payment: one transaction under the order's lock (lib/orders/payment.ts). It saves the payment and
// marks the order paid together, only for an open order whose dishes have all been served and whose bill is the
// amount this payment was worked out for; a repeat of the same payment returns the one already recorded.
// ---------------------------------------------------------------------------
// What an action was let through on, handed to the service so it can check it again inside its transaction.
const entitlementOf = (access: { role: string; businessId: string }, permission: "payment:record" | "payment:correct" | "payment:combine" | "payment:discount" = "payment:record"): Entitlement => ({
  role: access.role,
  businessId: access.businessId,
  permission,
});

// A discount at checkout (billing 5/5, #159) needs its own permission (payment:discount: owner and restaurant admin, never
// handed to anyone else) on top of the one for taking the payment. Returns the refusal, or null when all is well.
// Parsing and the amounts are the service's job (lib/orders/payment.ts, combined-payment.ts); this is only "may they".
async function discountRefusal(discount: unknown): Promise<string | null> {
  if (discount === undefined || discount === null) return null;
  const access = await requirePermission("payment:discount");
  return access.ok ? null : access.error;
}

/** Whether this person may add a discount right now: the permission and the server switch. The screens show the control only then. */
const mayDiscount = (role: string) => can(role, "payment:discount") && checkoutDiscountsEnabled();

export async function recordPayment(dto: RecordPaymentDTO): Promise<{
  success: boolean;
  payment?: Payment;
  error?: string;
  /** Why it was refused, so the screen can react: "changed" or "cancelled" end this request id for good. */
  code?: string;
}> {
  try {
    // Taking payment is for whoever runs the restaurant (payment:record). Allowlist: kitchen, waiter and any
    // unknown or future role are refused, as is a caller with no readable role.
    const access = await requirePermission("payment:record");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    if (!dto.participants?.length) {
      return { success: false, error: "At least one participant is required" };
    }

    const participantsJson = sanitizeParticipantArray(dto.participants);
    // The payers are checked from the request alone first (recordOrderPayment checks them again, so no other caller
    // can skip it), then everything that depends on the order itself (open, served, the amount, the split) under its lock.
    const problem = payerProblem(dto.payment_mode, dto.split_strategy, participantsJson);
    if (problem) return { success: false, error: problem };
    const refused = await discountRefusal(dto.discount);
    if (refused) return { success: false, error: refused };

    const recorded = await recordOrderPayment({
      businessId,
      actorUserId: access.userId,
      orderId: dto.order_id,
      requestId: dto.request_id,
      quoteFingerprint: dto.quote_fingerprint,
      paymentMode: dto.payment_mode,
      splitStrategy: dto.split_strategy,
      participants: participantsJson,
      header: inferHeaderFromParticipants(participantsJson),
      entitlement: entitlementOf(access),
      discount: dto.discount,
      discountEntitlement: entitlementOf(access, "payment:discount"),
      audit: await auditContextFrom(access),
    });
    if (!recorded.ok) return { success: false, error: recorded.error, code: recorded.code };

    revalidatePath("/owner-dashboard/order");
    revalidatePath("/owner-dashboard/transactions");
    revalidatePath("/owner-dashboard/dashboard");
    invalidateOrderTablesCache(businessId);
    invalidateAnalyticsCache(businessId);
    notifyAnalyticsUpdate(businessId);
    return { success: true, payment: recorded.payment };
  } catch (error) {
    // The discount permission was taken away while the request was running: nothing was paid, and the person is told why.
    if (error instanceof EntitlementLost) return { success: false, error: error.message };
    console.error("Error recording payment:", error);
    return {
      success: false,
      error:
        await userError(error, "Failed to record payment"),
    };
  }
}

// ---------------------------------------------------------------------------
// The checkout contract (billing 3/5, #157). All need payment:record (the owner, a restaurant admin, or a waiter the owner
// has allowed), filtered by the business.
//   getCheckoutQuote       the bill as the server works it out now, with the fingerprint the confirm is checked against
//   lookupCheckout         what the server recorded for a request id: nothing, completed (with its payment), cancelled
//   abandonCheckout        records "cancelled" for a request id (or returns the row already there). Returns no money.
// ---------------------------------------------------------------------------
export async function getCheckoutQuote(
  orderId: string,
  discount?: unknown,
): Promise<{
  success: boolean;
  quote?: CheckoutQuote;
  /** May this person add a discount here now (permission and server switch)? The dialog shows "Add discount" only when true. */
  discounts?: boolean;
  error?: string;
}> {
  try {
    const access = await requirePermission("payment:record");
    if (!access.ok) return { success: false, error: access.error };
    const quote = await buildQuote(pool, access.businessId, orderId);
    if (!quote) return { success: false, error: "Order not found" };
    const discounts = mayDiscount(access.role);
    const { payment_status, ...undiscounted } = quote;
    void payment_status;
    if (discount === undefined || discount === null) return { success: true, quote: undiscounted, discounts };

    // The bill with a discount on it: what the owner would be asked to confirm. The same arithmetic the payment uses.
    const refused = await discountRefusal(discount);
    if (refused) return { success: false, error: refused, discounts };
    if (!checkoutDiscountsEnabled()) return { success: false, error: "Discounts are switched off.", discounts };
    const parsed = parseDiscountInput(discount);
    if (!parsed.ok) return { success: false, error: parsed.error, discounts };
    const applied = applyDiscount([undiscounted], parsed.discount, () => "This bill");
    if (!applied.ok) return { success: false, error: applied.error, discounts };
    return { success: true, quote: applied.quotes[0], discounts };
  } catch (error) {
    console.error("Error reading the checkout quote:", error);
    return { success: false, error: "Could not read the bill" };
  }
}

export async function lookupCheckout(requestId: string): Promise<{ success: boolean; lookup?: CheckoutLookup; error?: string }> {
  try {
    const access = await requirePermission("payment:record");
    if (!access.ok) return { success: false, error: access.error };
    if (!isValidRequestId(requestId)) return { success: false, error: "This checkout request is not valid. Reload the page." };
    return { success: true, lookup: await lookupCheckoutRequest(access.businessId, requestId) };
  } catch (error) {
    console.error("Error looking up the checkout request:", error);
    return { success: false, error: "Could not reach the server. Try again." };
  }
}

export async function abandonCheckout(requestId: string): Promise<{ success: boolean; result?: AbandonResult; error?: string }> {
  try {
    const access = await requirePermission("payment:record");
    if (!access.ok) return { success: false, error: access.error };
    const result = await abandonCheckoutRequest({ businessId: access.businessId, requestId, actorUserId: access.userId });
    if (!result.ok) return { success: false, error: result.error };
    return { success: true, result };
  } catch (error) {
    console.error("Error abandoning the checkout request:", error);
    return { success: false, error: "Could not reach the server. It is still unresolved: try again." };
  }
}

// ---------------------------------------------------------------------------
// Combined billing (billing 4/5, #158): several tables in ONE payment, one payer. Owner and restaurant admin only, never
// delegable (payment:combine; the group edit is payment:correct), filtered by the signed-in person's business. Both
// transactions check the permission again inside (assertEntitled). `enabled` is the server switch
// COMBINED_BILLING_ENABLED: the screens hide the action when it is off, and the server refuses a new combined quote or confirm anyway (a recorded result is still answered).
//   getCombineOptions   the other open tables that could be added, each with its dishes, charges, amount and why not
//   getCombinedReview   the selected tables' review and the combined total with its fingerprint
//   recordCombined      confirm the payment (one transaction, all tables or none)
//   updateCombinedPayer the group edit: payer details on the group and every row, never amounts
// ---------------------------------------------------------------------------
/** The payment dialog's button check: one cheap query, not the full list (that is read when the picker opens). */
export async function canCombineTables(orderId: string): Promise<{ success: boolean; available?: boolean; error?: string }> {
  try {
    const access = await requirePermission("payment:combine");
    if (!access.ok) return { success: false, error: access.error };
    if (!combinedBillingEnabled()) return { success: true, available: false };
    const ids = normaliseOrderIds([orderId]);
    if (!ids) return { success: false, error: "Order not found" };
    return { success: true, available: await hasCombineCandidate(access.businessId, ids[0]) };
  } catch (error) {
    console.error("Error checking whether tables can be combined:", error);
    return { success: false, error: "Could not read the other tables" };
  }
}

export async function getCombineOptions(orderId: string): Promise<{ success: boolean; enabled?: boolean; tables?: CombinedTableView[]; error?: string }> {
  try {
    const access = await requirePermission("payment:combine");
    if (!access.ok) return { success: false, error: access.error };
    const enabled = combinedBillingEnabled();
    if (!enabled) return { success: true, enabled, tables: [] };
    const ids = normaliseOrderIds([orderId]);
    if (!ids) return { success: false, error: "Order not found" };
    return { success: true, enabled, tables: await listCombineOptions(access.businessId, ids[0]) };
  } catch (error) {
    console.error("Error reading the tables that can be combined:", error);
    return { success: false, error: "Could not read the other tables" };
  }
}

export type CombinedReview = {
  enabled: boolean;
  /** May this person add a discount here now (permission and server switch)? */
  discounts: boolean;
  tables: CombinedTableView[];
  total: number;
  subtotal: number;
  /** The discount over all the tables (0 when none), divided between them (each table's share is in `tables`). */
  discount: number;
  gst: number;
  service_charge: number;
  fingerprint: string;
};

export async function getCombinedReview(
  orderIds: string[],
  discount?: unknown,
): Promise<{ success: boolean; review?: CombinedReview; error?: string }> {
  try {
    const access = await requirePermission("payment:combine");
    if (!access.ok) return { success: false, error: access.error };
    // A new combined quote needs the switch (a lookup or a recorded result does not go through here).
    if (!combinedBillingEnabled()) return { success: false, error: "Paying several tables together is switched off." };
    const ids = normaliseOrderIds(orderIds);
    if (!ids) return { success: false, error: "One of the tables is not valid" };
    if (ids.length < MIN_COMBINED_TABLES || ids.length > MAX_COMBINED_TABLES) {
      return { success: false, error: `Choose from ${MIN_COMBINED_TABLES} to ${MAX_COMBINED_TABLES} tables` };
    }
    let checked: CheckedDiscount | null = null;
    if (discount !== undefined && discount !== null) {
      const refused = await discountRefusal(discount);
      if (refused) return { success: false, error: refused };
      if (!checkoutDiscountsEnabled()) return { success: false, error: "Discounts are switched off." };
      const parsed = parseDiscountInput(discount);
      if (!parsed.ok) return { success: false, error: parsed.error };
      checked = parsed.discount;
    }
    const review = await readCombinedReview(access.businessId, ids, checked);
    if (!review) return { success: false, error: "One of the tables was not found" };
    if ("error" in review) return { success: false, error: review.error };
    const { quote } = review;
    return {
      success: true,
      review: {
        enabled: true,
        discounts: mayDiscount(access.role),
        tables: review.tables,
        total: quote.total,
        subtotal: quote.subtotal,
        discount: quote.discount,
        gst: quote.gst,
        service_charge: quote.service_charge,
        fingerprint: quote.fingerprint,
      },
    };
  } catch (error) {
    console.error("Error reading the combined review:", error);
    return { success: false, error: "Could not read the bills" };
  }
}

export async function recordCombined(dto: RecordCombinedPaymentDTO): Promise<{
  success: boolean;
  /** One of the group's payments: the receipt page shows the whole group from any of them. */
  paymentId?: string;
  groupId?: string;
  error?: string;
  code?: string;
}> {
  try {
    const access = await requirePermission("payment:combine");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;
    if (!dto.participants?.length) return { success: false, error: "At least one participant is required" };
    const participants = sanitizeParticipantArray(dto.participants);
    const refused = await discountRefusal(dto.discount);
    if (refused) return { success: false, error: refused };

    const recorded = await recordCombinedPayment({
      businessId,
      actorUserId: access.userId,
      orderIds: dto.order_ids,
      requestId: dto.request_id,
      quoteFingerprint: dto.quote_fingerprint,
      participants,
      audit: await auditContextFrom(access),
      entitlement: entitlementOf(access, "payment:combine"),
      discount: dto.discount,
      discountEntitlement: entitlementOf(access, "payment:discount"),
    });
    if (!recorded.ok) return { success: false, error: recorded.error, code: recorded.code };

    revalidatePath("/owner-dashboard/order");
    revalidatePath("/owner-dashboard/transactions");
    revalidatePath("/owner-dashboard/dashboard");
    invalidateOrderTablesCache(businessId);
    invalidateAnalyticsCache(businessId);
    notifyAnalyticsUpdate(businessId);
    return { success: true, paymentId: recorded.payments[0]?.id, groupId: recorded.group.id };
  } catch (error) {
    // An unexpected failure: log the detail here, show the owner a fixed message (never the raw error text).
    // The permission was taken away while the request was running: nothing was paid, and the person is told why.
    if (error instanceof EntitlementLost) return { success: false, error: error.message };
    console.error("Error recording the combined payment:", error);
    return { success: false, error: await userError(error, "Could not record the payment. Please check the payments list before trying again.") };
  }
}

export async function updateCombinedPayer(
  groupId: string,
  updates: { phone_number?: string; journal_number?: string; bank_name?: string },
): Promise<{ success: boolean; participant?: PaymentParticipant; error?: string }> {
  try {
    const access = await requirePermission("payment:correct");
    if (!access.ok) return { success: false, error: access.error };
    if (typeof groupId !== "string" || !updates || typeof updates !== "object") {
      return { success: false, error: "The payer details are not valid" };
    }
    const result = await updateGroupPayer({ businessId: access.businessId, groupId, updates, audit: await auditContextFrom(access), entitlement: entitlementOf(access, "payment:correct") });
    if (!result.ok) return { success: false, error: result.error };
    revalidatePath("/owner-dashboard/transactions");
    return { success: true, participant: result.participant };
  } catch (error) {
    if (error instanceof EntitlementLost) return { success: false, error: error.message };
    console.error("Error updating the combined payment:", error);
    return { success: false, error: await userError(error, "Could not update the payment") };
  }
}

// ---------------------------------------------------------------------------
// Update payment details (phone number, journal number, payment method)
// ---------------------------------------------------------------------------
export async function updatePayment(
  paymentId: string,
  updates: {
    payment_mode?: "pay_all" | "split_bill";
    split_strategy?: "none" | "equal" | "by_item" | "percentage";
  },
): Promise<{
  success: boolean;
  payment?: Payment;
  error?: string;
}> {
  try {
    const access = await requirePermission("payment:correct");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    // One transaction: the grant (if this person acts on one) is checked again where the row is changed, and the row is
    // locked so two corrections cannot interleave. Another restaurant's payment is "not found", as before.
    const audit = await auditContextFrom(access);
    const payment = await withTransaction(async (db) => {
      await assertEntitled(db, entitlementOf(access, "payment:correct"));
      const found = await db.query<{ payment_mode: string; split_strategy: string; table_number: string | null; payment_group_id: string | null }>(
        `SELECT p.payment_mode, p.split_strategy, p.payment_group_id, t.table_number
           FROM public.payments p
           JOIN public.orders o ON o.id = p.order_id
           LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
          WHERE p.id = $1 AND p.business_id = $2
            FOR UPDATE OF p`,
        [paymentId, businessId],
      );
      const before = found.rows[0];
      if (!before) return null;
      // A row of a combined payment is never edited alone: its payer, method and split belong to the whole payment.
      if (before.payment_group_id) return "grouped" as const;
      const updated = await db.query(
        `UPDATE public.payments
            SET payment_mode = COALESCE($3, payment_mode), split_strategy = COALESCE($4, split_strategy)
          WHERE id = $1 AND business_id = $2
        RETURNING *`,
        [paymentId, businessId, updates.payment_mode ?? null, updates.split_strategy ?? null],
      );
      const row = updated.rows[0] ?? null;
      if (row) {
        // Written in this transaction, from the state locked above. Nothing changed, nothing recorded.
        const changes = diffChanges(before, row, ["payment_mode", "split_strategy"]);
        if (hasChanges(changes)) {
          await recordAudit(db, audit, {
            action: "payment.update",
            target: { type: "payment", id: paymentId, label: before.table_number ? `Table ${before.table_number}` : "a bill" },
            changes,
            detail: { table: before.table_number ?? "" },
          });
        }
      }
      return row;
    });
    if (payment === "grouped") return { success: false, error: GROUPED_PAYMENT_NOT_EDITABLE };
    if (!payment) return { success: false, error: "Payment not found" };

    revalidatePath("/owner-dashboard/transactions");
    return { success: true, payment: payment as Payment };
  } catch (error) {
    console.error("Error updating payment:", error);
    return {
      success: false,
      error:
        await userError(error, "Failed to update payment"),
    };
  }
}

// ---------------------------------------------------------------------------
// Update payment participant details (phone number, journal number, method)
// ---------------------------------------------------------------------------
export async function updatePaymentParticipant(
  paymentId: string,
  participantId: string,
  updates: {
    phone_number?: string;
    journal_number?: string;
    bank_name?: string;
  },
): Promise<{
  success: boolean;
  participant?: PaymentParticipant;
  error?: string;
}> {
  try {
    const access = await requirePermission("payment:correct");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    // One transaction, the payment row locked: the grant (if this person acts on one) is checked again where the row is
    // changed, and two corrections cannot overwrite each other's participants.
    const audit = await auditContextFrom(access);
    const outcome = await withTransaction(
      async (db): Promise<{ error: string } | { participant: PaymentParticipant }> => {
        await assertEntitled(db, entitlementOf(access, "payment:correct"));
        const found = await db.query<{ participants_json: PaymentParticipant[] | null; table_number: string | null; payment_group_id: string | null }>(
          `SELECT p.participants_json, p.payment_group_id, t.table_number
             FROM public.payments p
             JOIN public.orders o ON o.id = p.order_id
             LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
            WHERE p.id = $1 AND p.business_id = $2
              FOR UPDATE OF p`,
          [paymentId, businessId],
        );
        if (!found.rows[0]) return { error: "Payment participant not found" };
        if (found.rows[0].payment_group_id) return { error: GROUPED_PAYMENT_NOT_EDITABLE };

        const participants = found.rows[0].participants_json ?? [];
        const targetIndex = participants.findIndex((participant) => participant.participant_id === participantId);
        if (targetIndex < 0) return { error: "Payment participant not found" };

        const updatedParticipants = [...participants];
        const current = updatedParticipants[targetIndex];
        const nextParticipant: PaymentParticipant = {
          ...current,
          ...(updates.phone_number !== undefined ? { phone_number: updates.phone_number.trim() } : {}),
          ...(updates.bank_name !== undefined
            ? {
                bank_name: updates.bank_name as PaymentParticipant["bank_name"],
                ...(updates.bank_name === "Cash" ? { journal_number: null } : {}),
              }
            : {}),
          ...(updates.journal_number !== undefined ? { journal_number: updates.journal_number || null } : {}),
        };

        if (nextParticipant.bank_name !== "Cash" && !nextParticipant.phone_number?.trim()) {
          return { error: "Phone number is required for non-cash payments" };
        }
        if (nextParticipant.bank_name !== "Cash" && !nextParticipant.journal_number?.trim()) {
          return { error: "Journal number is required for non-cash payment methods" };
        }

        updatedParticipants[targetIndex] = nextParticipant;
        const headerSummary = inferHeaderFromParticipants(updatedParticipants);
        await db.query(
          `UPDATE public.payments
              SET participants_json = $3::jsonb, phone_number = $4, journal_number = $5, bank_name = $6
            WHERE id = $1 AND business_id = $2`,
          [paymentId, businessId, JSON.stringify(updatedParticipants), headerSummary.phone_number, headerSummary.journal_number, headerSummary.bank_name],
        );

        // Which fields were corrected, never their values (phone and journal numbers are personal and payment details).
        const fields = (["phone_number", "journal_number", "bank_name"] as const).filter((key) => (current[key] ?? null) !== (nextParticipant[key] ?? null));
        if (fields.length > 0) {
          await recordAudit(db, audit, {
            action: "payment.participant.update",
            target: { type: "payment", id: paymentId, label: found.rows[0].table_number ? `Table ${found.rows[0].table_number}` : "a bill" },
            changes: diffChanges({ method: current.bank_name }, { method: nextParticipant.bank_name }, ["method"]),
            detail: { table: found.rows[0].table_number ?? "", participant: `Person ${current.person_index ?? targetIndex + 1}`, fields },
          });
        }
        return { participant: nextParticipant };
      },
    );
    if ("error" in outcome) return { success: false, error: outcome.error };
    const nextParticipant = outcome.participant;

    revalidatePath("/owner-dashboard/transactions");
    return { success: true, participant: nextParticipant };
  } catch (error) {
    console.error("Error updating payment participant:", error);
    return {
      success: false,
      error:
        await userError(error, "Failed to update payment participant"),
    };
  }
}

// ---------------------------------------------------------------------------
// Transactions: payments and write-offs for the current business (owner only)
// ---------------------------------------------------------------------------
export async function getPaymentHistory(
  options: {
    page?: number;
    pageSize?: number;
    search?: string; // journal or phone number (payment or any payer), a write-off's reason, a table number
    bank?: string; // some payer used this method; hides write-offs
    date?: string; // "YYYY-MM-DD" in Bhutan time
    type?: TransactionsType;
    sortDir?: "asc" | "desc";
  } = {},
): Promise<{
  success: boolean;
  entries?: TransactionEntry[];
  /** Rows matching the filters. */
  total?: number;
  /** Every row, ignoring the filters. */
  allTotal?: number;
  /** What the matching payments brought in. */
  received?: number;
  /** What the matching write-offs did not bring in. */
  writtenOff?: number;
  error?: string;
}> {
  try {
    // Who wrote a bill off, and why, is the management's record (payment:history): the page is not for waiters, and neither is this read.
    const access = await requirePermission("payment:history");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;
    const { page = 1, pageSize = 10, search, bank, date, type = "all", sortDir = "desc" } = options;

    const listed = await readTransactionsPage(businessId, { page, pageSize, search, bank, date, type, sortDir });
    const paymentIds = listed.rows.filter((r) => r.kind === "payment").map((r) => r.id);
    const groupIds = listed.rows.filter((r) => r.kind === "combined").map((r) => r.id);
    const writeOffIds = listed.rows.filter((r) => r.kind === "written_off").map((r) => r.id);
    const [payments, groups, writeOffs] = await Promise.all([
      readPaymentsByIds(businessId, paymentIds),
      readGroupsByIds(businessId, groupIds),
      readWriteOffsByIds(businessId, writeOffIds),
    ]);
    const paymentById = new Map(payments.map((payment) => [payment.id, normalizePayment(payment)]));
    const groupById = new Map(groups.map((g) => [g.id, g]));
    const writeOffById = new Map(writeOffs.map((w) => [w.id, w]));

    const entries: TransactionEntry[] = listed.rows.flatMap((row): TransactionEntry[] => {
      if (row.kind === "payment") {
        const payment = paymentById.get(row.id);
        return payment ? [{ kind: "payment", payment }] : [];
      }
      if (row.kind === "combined") {
        const group = groupById.get(row.id);
        return group ? [{ kind: "combined", group }] : [];
      }
      const writeOff = writeOffById.get(row.id);
      return writeOff ? [{ kind: "written_off", writeOff }] : [];
    });

    return {
      success: true,
      entries,
      total: listed.total,
      allTotal: listed.allTotal,
      received: listed.received,
      writtenOff: listed.writtenOff,
    };
  } catch (error) {
    console.error("Error fetching payment history:", error);
    return {
      success: false,
      error:
        await userError(error, "Failed to fetch payment history"),
    };
  }
}

// A payment row as the page shows it: every payer with an id and a number, and the mode and split filled in for
// rows written before those columns existed.
function normalizePayment(payment: Payment & Record<string, unknown>): Payment {
  const participants = (
    (payment.participants_json as PaymentParticipant[] | null) ?? []
  ).map((participant, index) => ({
    ...participant,
    participant_id:
      participant.participant_id || `participant-${index + 1}-${payment.id}`,
    person_index: participant.person_index || index + 1,
    selected_items: participant.selected_items || [],
  }));
  const mode = payment.payment_mode === "split_bill" ? "split_bill" : "pay_all";
  return {
    ...payment,
    payment_mode: mode,
    split_strategy: mode === "split_bill" ? payment.split_strategy || "equal" : "none",
    participants,
  } as Payment;
}

// ---------------------------------------------------------------------------
// Get receipt data for a payment (owner, admin and waiter, business-scoped)
// ---------------------------------------------------------------------------
export async function getReceiptData(paymentId: string): Promise<{
  success: boolean;
  receipt?: ReceiptData;
  error?: string;
}> {
  try {
    // Bills are for the owner, an admin and a waiter (receipt:view); kitchen and bar handle preparation only.
    const access = await requirePermission("receipt:view");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;
    const supabase = await createSupabaseServerClient();

    const { data: payment, error: paymentError } = await supabase
      .from("payments")
      .select(
        "id, order_id, business_id, created_at, payment_mode, split_strategy, total_amount, participants_json, payment_group_id, calc_policy_version, subtotal_before_discount, discount_amount, gst_amount, service_charge_amount, net_due, discount_reason, packaging_amount",
      )
      .eq("id", paymentId)
      .eq("business_id", businessId)
      .single();

    if (paymentError || !payment) {
      return { success: false, error: "Payment not found" };
    }

    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select("id, table_id, kind, items, subtotal, gst_rate, service_charge_rate")
      .eq("id", payment.order_id)
      .eq("business_id", businessId)
      .single();

    if (orderError || !order) {
      return { success: false, error: "Order not found for this payment" };
    }

    // A takeaway has no table: its receipt says "Takeaway".
    const isTakeaway = order.kind === "takeaway";
    let tableNumber = "Takeaway";
    if (!isTakeaway) {
      const { data: table, error: tableError } = await supabase
        .from("restaurant_tables")
        .select("table_number")
        .eq("id", order.table_id)
        .eq("business_id", businessId)
        .single();

      if (tableError || !table) {
        return { success: false, error: "Table not found for this payment" };
      }
      tableNumber = table.table_number;
    }

    // businessId is already verified for this user, so the restaurant header
    // is read with the service role. Waiters can't rely on RLS to read the
    // owner's profile row (and shouldn't need to once user_profiles is locked down).
    const { data: businessInfo, error: businessInfoError } = await supabaseAdmin
      .from("business_information")
      .select("user_id, location, gst_number")
      .eq("id", businessId)
      .single();

    if (businessInfoError || !businessInfo) {
      return { success: false, error: "Business information not found" };
    }

    let businessName = "Restaurant";
    let businessPhone: string | null = null;

    if (businessInfo.user_id) {
      const { data: profile } = await supabaseAdmin
        .from("user_profiles")
        .select("business_name, phone_number")
        .eq("id", businessInfo.user_id)
        .maybeSingle();

      if (profile) {
        businessName = profile.business_name || businessName;
        businessPhone = profile.phone_number || null;
      }
    }

    const items = mergeReceiptLines(normalizeReceiptItems(order.items));
    // The bill as it was worked out when it was paid (a snapshot), else today's calculation from the order.
    const totals = hasSnapshot(payment)
      ? snapshotReceiptTotals(order, payment)
      : computeReceiptTotals(order.subtotal, order.gst_rate, order.service_charge_rate, payment.total_amount);
    const paidBy = buildPaidByLines(
      payment.participants_json as PaymentParticipant[] | null,
    );

    const receipt: ReceiptData = {
      payment_id: payment.id,
      order_id: order.id,
      paid_at: payment.created_at,
      table_number: tableNumber,
      ...(isTakeaway ? { kind: "takeaway" as const } : {}),
      payment_mode:
        payment.payment_mode === "split_bill" ? "split_bill" : "pay_all",
      split_strategy: payment.split_strategy || "none",
      paid_by: paidBy,
      restaurant: {
        business_name: businessName,
        location: businessInfo.location,
        phone_number: businessPhone,
        // The restaurant's current GST No (not snapshotted, like its name and phone): null when none is set.
        gst_number: (businessInfo.gst_number as string | null) ?? null,
      },
      items,
      ...totals,
      ...(isTakeaway && hasSnapshot(payment) && Number(payment.packaging_amount ?? 0) > 0
        ? { packaging_amount: Number(payment.packaging_amount) }
        : {}),
      discount_reason: totals.discount_amount > 0 ? (payment.discount_reason ?? null) : null,
    };

    // One of several tables paid together: the receipt is the whole payment's (every table, one total, one payer).
    if (payment.payment_group_id) {
      const rows = await readGroupReceipt(businessId, payment.payment_group_id);
      if (!rows) return { success: false, error: "Payment not found" };
      const tables = rows.tables.map((row): ReceiptGroupTable => {
        const t = hasSnapshot(row)
          ? snapshotReceiptTotals({ gst_rate: row.gst_rate, service_charge_rate: row.service_charge_rate }, {
              subtotal_before_discount: row.subtotal_before_discount,
              discount_amount: row.discount_amount,
              gst_amount: row.gst_amount,
              service_charge_amount: row.service_charge_amount,
              net_due: row.net_due,
            })
          : computeReceiptTotals(row.order_subtotal, row.gst_rate, row.service_charge_rate, row.total_amount);
        return {
          payment_id: row.payment_id,
          order_id: row.order_id,
          table_number: row.table_number,
          items: mergeReceiptLines(normalizeReceiptItems(row.items)),
          subtotal: t.subtotal,
          discount_amount: t.discount_amount,
          gst_rate: t.gst_rate,
          gst_amount: t.gst_amount,
          service_charge_rate: t.service_charge_rate,
          service_charge_amount: t.service_charge_amount,
          total: t.total,
        };
      });
      const sum = (pick: (t: ReceiptGroupTable) => number) => round2(tables.reduce((acc, t) => acc + pick(t), 0));
      const common = (pick: (t: ReceiptGroupTable) => number) =>
        tables.length > 0 && tables.every((t) => pick(t) === pick(tables[0])) ? pick(tables[0]) : 0;
      Object.assign(receipt, {
        paid_at: rows.group.created_at,
        table_number: tables.map((t) => t.table_number).join(", "),
        payment_mode: "pay_all",
        split_strategy: "none",
        paid_by: buildPaidByLines(rows.group.participants_json as PaymentParticipant[] | null),
        subtotal: sum((t) => t.subtotal),
        discount_amount: sum((t) => t.discount_amount),
        discount_reason: rows.group.discount_reason,
        gst_amount: sum((t) => t.gst_amount),
        gst_rate: common((t) => t.gst_rate),
        service_charge_amount: sum((t) => t.service_charge_amount),
        service_charge_rate: common((t) => t.service_charge_rate),
        adjustment: round2(rows.group.total_amount - sum((t) => t.total)),
        total: round2(rows.group.total_amount),
        group: { id: payment.payment_group_id, tables },
      } satisfies Partial<ReceiptData>);
    }

    return { success: true, receipt };
  } catch (error) {
    console.error("Error fetching receipt data:", error);
    return {
      success: false,
      error: await userError(error, "Failed to fetch receipt"),
    };
  }
}
