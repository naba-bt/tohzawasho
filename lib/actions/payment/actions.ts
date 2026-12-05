"use server";

import { requirePermission } from "@/lib/auth/roles";
import { auditContextFrom } from "@/lib/audit/context";
import { recordAudit } from "@/lib/audit/record";
import { diffChanges, hasChanges } from "@/lib/audit/diff";
import { assertEntitled, type Entitlement } from "@/lib/auth/entitlement";
import { withTransaction } from "@/lib/db";
import { recordOrderPayment } from "@/lib/orders/payment";
import { payerProblem } from "@/lib/orders/split-validation";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
import {
  Payment,
  PaymentParticipant,
  ReceiptData,
  RecordPaymentDTO,
  type TransactionEntry,
} from "@/lib/types/order";
import { readPaymentsByIds, readTransactionsPage, readWriteOffsByIds } from "@/lib/orders/transactions";
import {
  buildPaidByLines,
  computeReceiptTotals,
  normalizeReceiptItems,
} from "@/lib/utils/receipt";
import { mergeReceiptLines } from "@/lib/utils/group-lines";
import type { TransactionsType } from "@/lib/utils/transactions-query";
import { revalidatePath, revalidateTag } from "next/cache";


function round2(value: number) {
  return Math.round(value * 100) / 100;
}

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
const entitlementOf = (access: { role: string; businessId: string }): Entitlement => ({
  role: access.role,
  businessId: access.businessId,
  permission: "payment:record",
});

export async function recordPayment(dto: RecordPaymentDTO): Promise<{
  success: boolean;
  payment?: Payment;
  error?: string;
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

    const recorded = await recordOrderPayment({
      businessId,
      orderId: dto.order_id,
      paymentMode: dto.payment_mode,
      splitStrategy: dto.split_strategy,
      participants: participantsJson,
      header: inferHeaderFromParticipants(participantsJson),
      entitlement: entitlementOf(access),
      audit: await auditContextFrom(access),
    });
    if (!recorded.ok) return { success: false, error: recorded.error };

    revalidatePath("/owner-dashboard/order");
    revalidatePath("/owner-dashboard/transactions");
    revalidatePath("/owner-dashboard/dashboard");
    invalidateOrderTablesCache(businessId);
    invalidateAnalyticsCache(businessId);
    notifyAnalyticsUpdate(businessId);
    return { success: true, payment: recorded.payment };
  } catch (error) {
    console.error("Error recording payment:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to record payment",
    };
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
    const access = await requirePermission("payment:record");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    // One transaction: the grant (if this person acts on one) is checked again where the row is changed, and the row is
    // locked so two corrections cannot interleave. Another restaurant's payment is "not found", as before.
    const audit = await auditContextFrom(access);
    const payment = await withTransaction(async (db) => {
      await assertEntitled(db, entitlementOf(access));
      const found = await db.query<{ payment_mode: string; split_strategy: string; table_number: string | null }>(
        `SELECT p.payment_mode, p.split_strategy, t.table_number
           FROM public.payments p
           JOIN public.orders o ON o.id = p.order_id
           LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
          WHERE p.id = $1 AND p.business_id = $2
            FOR UPDATE OF p`,
        [paymentId, businessId],
      );
      const before = found.rows[0];
      if (!before) return null;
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
    if (!payment) return { success: false, error: "Payment not found" };

    revalidatePath("/owner-dashboard/transactions");
    return { success: true, payment: payment as Payment };
  } catch (error) {
    console.error("Error updating payment:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to update payment",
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
    const access = await requirePermission("payment:record");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    // One transaction, the payment row locked: the grant (if this person acts on one) is checked again where the row is
    // changed, and two corrections cannot overwrite each other's participants.
    const audit = await auditContextFrom(access);
    const outcome = await withTransaction(
      async (db): Promise<{ error: string } | { participant: PaymentParticipant }> => {
        await assertEntitled(db, entitlementOf(access));
        const found = await db.query<{ participants_json: PaymentParticipant[] | null; table_number: string | null }>(
          `SELECT p.participants_json, t.table_number
             FROM public.payments p
             JOIN public.orders o ON o.id = p.order_id
             LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
            WHERE p.id = $1 AND p.business_id = $2
              FOR UPDATE OF p`,
          [paymentId, businessId],
        );
        if (!found.rows[0]) return { error: "Payment participant not found" };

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
        error instanceof Error
          ? error.message
          : "Failed to update payment participant",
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
    const writeOffIds = listed.rows.filter((r) => r.kind === "written_off").map((r) => r.id);
    const [payments, writeOffs] = await Promise.all([
      readPaymentsByIds(businessId, paymentIds),
      readWriteOffsByIds(businessId, writeOffIds),
    ]);
    const paymentById = new Map(payments.map((payment) => [payment.id, normalizePayment(payment)]));
    const writeOffById = new Map(writeOffs.map((w) => [w.id, w]));

    const entries: TransactionEntry[] = listed.rows.flatMap((row): TransactionEntry[] => {
      if (row.kind === "payment") {
        const payment = paymentById.get(row.id);
        return payment ? [{ kind: "payment", payment }] : [];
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
        error instanceof Error
          ? error.message
          : "Failed to fetch payment history",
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
        "id, order_id, business_id, created_at, payment_mode, split_strategy, total_amount, participants_json",
      )
      .eq("id", paymentId)
      .eq("business_id", businessId)
      .single();

    if (paymentError || !payment) {
      return { success: false, error: "Payment not found" };
    }

    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select("id, table_id, items, subtotal, gst_rate, service_charge_rate")
      .eq("id", payment.order_id)
      .eq("business_id", businessId)
      .single();

    if (orderError || !order) {
      return { success: false, error: "Order not found for this payment" };
    }

    const { data: table, error: tableError } = await supabase
      .from("restaurant_tables")
      .select("table_number")
      .eq("id", order.table_id)
      .eq("business_id", businessId)
      .single();

    if (tableError || !table) {
      return { success: false, error: "Table not found for this payment" };
    }

    // businessId is already verified for this user, so the restaurant header
    // is read with the service role. Waiters can't rely on RLS to read the
    // owner's profile row (and shouldn't need to once user_profiles is locked down).
    const { data: businessInfo, error: businessInfoError } = await supabaseAdmin
      .from("business_information")
      .select("user_id, location")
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
    const totals = computeReceiptTotals(
      order.subtotal,
      order.gst_rate,
      order.service_charge_rate,
      payment.total_amount,
    );
    const paidBy = buildPaidByLines(
      payment.participants_json as PaymentParticipant[] | null,
    );

    const receipt: ReceiptData = {
      payment_id: payment.id,
      order_id: order.id,
      paid_at: payment.created_at,
      table_number: table.table_number,
      payment_mode:
        payment.payment_mode === "split_bill" ? "split_bill" : "pay_all",
      split_strategy: payment.split_strategy || "none",
      paid_by: paidBy,
      restaurant: {
        business_name: businessName,
        location: businessInfo.location,
        phone_number: businessPhone,
      },
      items,
      ...totals,
    };

    return { success: true, receipt };
  } catch (error) {
    console.error("Error fetching receipt data:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to fetch receipt",
    };
  }
}
