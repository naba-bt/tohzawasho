"use server";

import { getCurrentUserBusinessId } from "@/lib/actions/order/actions";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
import {
  Payment,
  PaymentParticipant,
  ReceiptData,
  ReceiptLineItem,
  ReceiptPaymentLine,
  RecordPaymentDTO,
} from "@/lib/types/order";
import { revalidatePath, revalidateTag } from "next/cache";

const MONEY_TOLERANCE = 0.01;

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
    phone_number: participant.phone_number.trim(),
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
    phone_number: firstParticipant?.phone_number ?? null,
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

function normalizeReceiptItems(items: unknown): ReceiptLineItem[] {
  if (!Array.isArray(items)) return [];

  return items
    .map((item) => {
      const row = item as Partial<ReceiptLineItem> & {
        item_name?: string;
        size_name?: string;
        unit_price?: number | string;
        quantity?: number | string;
        subtotal?: number | string;
      };

      const quantity = Number(row.quantity || 0);
      const unitPrice = round2(Number(row.unit_price || 0));
      const subtotal = round2(Number(row.subtotal || quantity * unitPrice));

      return {
        line_id: row.line_id,
        item_name: row.item_name || "Unknown item",
        size_name: row.size_name || "Regular",
        quantity,
        unit_price: unitPrice,
        subtotal,
      };
    })
    .filter((item) => item.quantity > 0);
}

// ---------------------------------------------------------------------------
// Record payment — marks order as paid AND inserts a payments row atomically
// ---------------------------------------------------------------------------
export async function recordPayment(dto: RecordPaymentDTO): Promise<{
  success: boolean;
  payment?: Payment;
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();

    // Validate order belongs to this business and is still pending
    const { data: order, error: fetchError } = await supabase
      .from("orders")
      .select("id, payment_status, total")
      .eq("id", dto.order_id)
      .eq("business_id", businessId)
      .single();

    if (fetchError || !order)
      return { success: false, error: "Order not found" };
    if (order.payment_status === "completed")
      return { success: false, error: "Payment already completed" };

    // Enforce one final payment row per order at app-level.
    // This complements (and does not replace) the recommended DB unique constraint.
    const { data: existingPayment, error: existingPaymentError } =
      await supabase
        .from("payments")
        .select("id")
        .eq("business_id", businessId)
        .eq("order_id", dto.order_id)
        .limit(1)
        .maybeSingle();

    if (existingPaymentError) throw existingPaymentError;
    if (existingPayment) {
      return {
        success: false,
        error: "Payment already recorded for this order",
      };
    }

    if (!dto.participants?.length) {
      return { success: false, error: "At least one participant is required" };
    }
    if (dto.payment_mode === "pay_all" && dto.participants.length !== 1) {
      return {
        success: false,
        error: "Pay-all mode must include exactly one participant",
      };
    }
    if (dto.payment_mode === "split_bill" && dto.participants.length < 2) {
      return {
        success: false,
        error: "Split bill mode must include at least two participants",
      };
    }

    for (const participant of dto.participants) {
      if (!participant.phone_number.trim()) {
        return {
          success: false,
          error: "Participant phone number is required",
        };
      }
      if (!participant.bank_name) {
        return {
          success: false,
          error: "Participant payment method is required",
        };
      }
      if (
        participant.bank_name !== "Cash" &&
        !participant.journal_number?.trim()
      ) {
        return {
          success: false,
          error: "Journal number is required for non-cash payment methods",
        };
      }
      if (participant.amount <= 0) {
        return {
          success: false,
          error: "Participant amount must be greater than zero",
        };
      }
    }

    const participantsTotal = round2(
      dto.participants.reduce((sum, p) => sum + Number(p.amount || 0), 0),
    );
    const orderTotal = round2(Number(order.total || 0));
    if (Math.abs(participantsTotal - orderTotal) > MONEY_TOLERANCE) {
      return {
        success: false,
        error: "Participant amounts must equal order total",
      };
    }

    if (
      dto.payment_mode === "split_bill" &&
      dto.split_strategy === "percentage"
    ) {
      const percentageTotal = round2(
        dto.participants.reduce((sum, p) => sum + Number(p.percentage || 0), 0),
      );
      if (Math.abs(percentageTotal - 100) > MONEY_TOLERANCE) {
        return { success: false, error: "Percentages must total 100" };
      }
    }

    if (dto.payment_mode === "split_bill" && dto.split_strategy === "by_item") {
      const hasSelections = dto.participants.some(
        (participant) => (participant.selected_items || []).length > 0,
      );
      if (!hasSelections) {
        return {
          success: false,
          error: "Split-by-item mode requires item selections",
        };
      }
    }

    const participantsJson = sanitizeParticipantArray(dto.participants);
    const headerSummary = inferHeaderFromParticipants(participantsJson);

    // 1) Insert payment header and embedded participant details
    const { data: payment, error: insertError } = await supabase
      .from("payments")
      .insert({
        order_id: dto.order_id,
        business_id: businessId,
        payment_mode: dto.payment_mode,
        split_strategy: dto.split_strategy,
        total_amount: orderTotal,
        participant_count: participantsJson.length,
        participants_json: participantsJson,
        phone_number: headerSummary.phone_number,
        journal_number: headerSummary.journal_number,
        bank_name: headerSummary.bank_name,
      })
      .select()
      .single();

    if (insertError) {
      // Graceful message when DB-level uniqueness is enabled.
      if ((insertError as { code?: string }).code === "23505") {
        return {
          success: false,
          error: "Payment already recorded for this order",
        };
      }
      throw insertError;
    }

    // 2) Mark order as paid after payment record is successfully created
    const { error: updateError } = await supabase
      .from("orders")
      .update({
        payment_status: "completed",
        updated_at: new Date().toISOString(),
      })
      .eq("id", dto.order_id);

    if (updateError) {
      // Best-effort compensation to avoid half-written state (payment row exists while order stays pending).
      await supabase.from("payments").delete().eq("id", payment.id);
      throw updateError;
    }

    revalidatePath("/owner-dashboard/order");
    revalidatePath("/owner-dashboard/transactions");
    revalidatePath("/owner-dashboard/dashboard");
    invalidateOrderTablesCache(businessId);
    invalidateAnalyticsCache(businessId);
    notifyAnalyticsUpdate(businessId);
    return { success: true, payment: payment as Payment };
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
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();

    // Validate that the payment belongs to this business
    const { data: existing, error: fetchError } = await supabase
      .from("payments")
      .select("id")
      .eq("id", paymentId)
      .eq("business_id", businessId)
      .single();

    if (fetchError || !existing) {
      return { success: false, error: "Payment not found" };
    }

    // Update payment-level metadata only
    const { data: payment, error: updateError } = await supabase
      .from("payments")
      .update({
        ...(updates.payment_mode !== undefined && {
          payment_mode: updates.payment_mode,
        }),
        ...(updates.split_strategy !== undefined && {
          split_strategy: updates.split_strategy,
        }),
      })
      .eq("id", paymentId)
      .select()
      .single();

    if (updateError) throw updateError;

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
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();

    const { data: paymentOwner, error: ownerError } = await supabase
      .from("payments")
      .select("id, participants_json")
      .eq("id", paymentId)
      .eq("business_id", businessId)
      .single();

    if (ownerError || !paymentOwner) {
      return { success: false, error: "Payment participant not found" };
    }

    const participants = (paymentOwner.participants_json ??
      []) as PaymentParticipant[];
    const targetIndex = participants.findIndex(
      (participant) => participant.participant_id === participantId,
    );
    if (targetIndex < 0) {
      return { success: false, error: "Payment participant not found" };
    }

    const updatedParticipants = [...participants];
    const current = updatedParticipants[targetIndex];
    const nextParticipant: PaymentParticipant = {
      ...current,
      ...(updates.phone_number !== undefined
        ? { phone_number: updates.phone_number.trim() }
        : {}),
      ...(updates.bank_name !== undefined
        ? {
            bank_name: updates.bank_name as PaymentParticipant["bank_name"],
            ...(updates.bank_name === "Cash" ? { journal_number: null } : {}),
          }
        : {}),
      ...(updates.journal_number !== undefined
        ? { journal_number: updates.journal_number || null }
        : {}),
    };

    if (!nextParticipant.phone_number?.trim()) {
      return { success: false, error: "Phone number is required" };
    }
    if (
      nextParticipant.bank_name !== "Cash" &&
      !nextParticipant.journal_number?.trim()
    ) {
      return {
        success: false,
        error: "Journal number is required for non-cash payment methods",
      };
    }

    updatedParticipants[targetIndex] = nextParticipant;

    const headerSummary = inferHeaderFromParticipants(updatedParticipants);

    const { error: updateError } = await supabase
      .from("payments")
      .update({
        participants_json: updatedParticipants,
        phone_number: headerSummary.phone_number,
        journal_number: headerSummary.journal_number,
        bank_name: headerSummary.bank_name,
      })
      .eq("id", paymentId)
      .eq("business_id", businessId);

    if (updateError) throw updateError;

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
// Get payment / transaction history for the current business
// ---------------------------------------------------------------------------
export async function getPaymentHistory(
  options: {
    page?: number;
    pageSize?: number;
    search?: string; // journal number contains
    bank?: string; // exact bank_name match
    sortDir?: "asc" | "desc";
  } = {},
): Promise<{
  success: boolean;
  payments?: Payment[];
  total?: number;
  error?: string;
}> {
  try {
    const { page = 1, pageSize = 10, search, bank, sortDir = "desc" } = options;
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    let query = supabase
      .from("payments")
      .select("*, order:orders(total)", { count: "exact" })
      .eq("business_id", businessId)
      .order("created_at", { ascending: sortDir === "asc" })
      .range(from, to);

    if (search?.trim()) {
      // Search on payment header fields. Client-side UI also searches participant fields.
      query = query.or(
        `journal_number.ilike.%${search.trim()}%,phone_number.ilike.%${search.trim()}%`,
      );
    }
    if (bank && bank !== "all") query = query.eq("bank_name", bank);

    const { data, error, count } = await query;
    if (error) throw error;

    const normalized = (data || []).map((payment) => {
      const participants = (
        (payment.participants_json as PaymentParticipant[] | null) ?? []
      ).map((participant, index) => ({
        ...participant,
        participant_id:
          participant.participant_id ||
          `participant-${index + 1}-${payment.id}`,
        person_index: participant.person_index || index + 1,
        selected_items: participant.selected_items || [],
      }));

      const normalizedMode =
        payment.payment_mode === "split_bill" ? "split_bill" : "pay_all";
      const normalizedStrategy =
        normalizedMode === "split_bill"
          ? payment.split_strategy || "equal"
          : "none";

      return {
        ...payment,
        payment_mode: normalizedMode,
        split_strategy: normalizedStrategy,
        participants,
      };
    });

    return {
      success: true,
      payments: normalized as Payment[],
      total: count ?? 0,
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

// ---------------------------------------------------------------------------
// Get receipt data for a payment (owner/waiter business-scoped)
// ---------------------------------------------------------------------------
export async function getReceiptData(paymentId: string): Promise<{
  success: boolean;
  receipt?: ReceiptData;
  error?: string;
}> {
  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { success: false, error: "Not authenticated" };

    // Kitchen staff handle preparation only — bills are for owners/waiters.
    const { data: currentProfile } = await supabase
      .from("user_profiles")
      .select("role")
      .eq("id", user.id)
      .single();
    if (
      currentProfile?.role !== "restaurant-owner" &&
      currentProfile?.role !== "waiter"
    ) {
      return { success: false, error: "Not authorized" };
    }

    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const { data: payment, error: paymentError } = await supabase
      .from("payments")
      .select(
        "id, order_id, business_id, created_at, payment_mode, split_strategy, participants_json",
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

    const items = normalizeReceiptItems(order.items);
    const subtotal = round2(Number(order.subtotal || 0));
    const gstRate = round2(Number(order.gst_rate || 0));
    const serviceChargeRate = round2(Number(order.service_charge_rate || 0));
    const gstAmount = round2(subtotal * (gstRate / 100));
    const serviceChargeAmount = round2(subtotal * (serviceChargeRate / 100));
    // Derive the total from the printed lines so the bill always adds up.
    const total = round2(subtotal + gstAmount + serviceChargeAmount);

    const paidBy: ReceiptPaymentLine[] = (
      (payment.participants_json as PaymentParticipant[] | null) ?? []
    )
      .map((participant, index) => ({
        person_index: participant.person_index || index + 1,
        bank_name: participant.bank_name,
        journal_number:
          participant.bank_name === "Cash"
            ? null
            : participant.journal_number || null,
        amount: round2(Number(participant.amount || 0)),
      }))
      .sort((a, b) => a.person_index - b.person_index);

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
      subtotal,
      gst_rate: gstRate,
      gst_amount: gstAmount,
      service_charge_rate: serviceChargeRate,
      service_charge_amount: serviceChargeAmount,
      total,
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
