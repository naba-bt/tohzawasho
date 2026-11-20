"use server";

import { getCurrentUserBusinessId } from "@/lib/auth/business";
import { OWNER_ONLY, requireRole } from "@/lib/auth/roles";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
import {
  Payment,
  PaymentParticipant,
  ReceiptData,
  RecordPaymentDTO,
} from "@/lib/types/order";
import {
  buildPaidByLines,
  computeReceiptTotals,
  normalizeReceiptItems,
} from "@/lib/utils/receipt";
import { mergeReceiptLines } from "@/lib/utils/group-lines";
import {
  matchesPaymentSearch,
  zonedDayRange,
} from "@/lib/utils/transactions-query";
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

// ---------------------------------------------------------------------------
// Record payment — marks order as paid AND inserts a payments row atomically
// ---------------------------------------------------------------------------
export async function recordPayment(dto: RecordPaymentDTO): Promise<{
  success: boolean;
  payment?: Payment;
  error?: string;
}> {
  try {
    // Taking payment is the owner's job. Allowlist: kitchen, waiter and any unknown or future
    // role are refused, as is a caller with no readable role.
    const access = await requireRole(OWNER_ONLY);
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const supabase = await createSupabaseServerClient();

    // Validate order belongs to this business and is still pending, and check no
    // payment exists yet. The two reads are independent, so run them together.
    const [orderResult, existingPaymentResult] = await Promise.all([
      supabase
        .from("orders")
        .select("id, payment_status, total")
        .eq("id", dto.order_id)
        .eq("business_id", businessId)
        .single(),
      // Enforce one final payment row per order at app-level.
      // This complements (and does not replace) the recommended DB unique constraint.
      supabase
        .from("payments")
        .select("id")
        .eq("business_id", businessId)
        .eq("order_id", dto.order_id)
        .limit(1)
        .maybeSingle(),
    ]);

    const { data: order, error: fetchError } = orderResult;
    if (fetchError || !order)
      return { success: false, error: "Order not found" };
    if (order.payment_status === "completed")
      return { success: false, error: "Payment already completed" };
    // Only an open (pending) order can be paid. Any other state, such as a written-off tab, is
    // refused rather than quietly turned into "completed".
    if (order.payment_status !== "pending")
      return { success: false, error: "This order is not open for payment" };

    const { data: existingPayment, error: existingPaymentError } =
      existingPaymentResult;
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

    // 2) Mark order as paid after payment record is successfully created. The update only
    // applies to an order that is still pending AND still has the total this payment was worked out
    // for, so a change made in between (another device adding or removing a line, a state this code
    // does not know) cannot be overwritten with "completed" or paid at the wrong amount.
    const { data: paidRows, error: updateError } = await supabase
      .from("orders")
      .update({
        payment_status: "completed",
        updated_at: new Date().toISOString(),
      })
      .eq("id", dto.order_id)
      .eq("business_id", businessId)
      .eq("payment_status", "pending")
      .eq("total", order.total)
      .select("id");

    if (updateError || !paidRows || paidRows.length === 0) {
      // Best-effort compensation to avoid half-written state (payment row exists while order stays pending).
      await supabase
        .from("payments")
        .delete()
        .eq("id", payment.id)
        .eq("business_id", businessId);
      if (updateError) throw updateError;

      // Say which of the two happened: the order is no longer open, or its lines changed.
      const { data: nowOrder } = await supabase
        .from("orders")
        .select("payment_status")
        .eq("id", dto.order_id)
        .eq("business_id", businessId)
        .maybeSingle();
      if (nowOrder && nowOrder.payment_status === "pending") {
        return {
          success: false,
          error:
            "The order changed while the payment was being recorded. Please check the bill and try again.",
        };
      }
      return { success: false, error: "This order is not open for payment" };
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
    const access = await requireRole(OWNER_ONLY);
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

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
      .eq("business_id", businessId)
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
    const access = await requireRole(OWNER_ONLY);
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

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
    search?: string; // journal or phone number, on the payment or any payer
    bank?: string; // some payer used this method
    date?: string; // "YYYY-MM-DD" in Bhutan time
    sortDir?: "asc" | "desc";
  } = {},
): Promise<{
  success: boolean;
  payments?: Payment[];
  /** Payments matching the filters. */
  total?: number;
  /** Every payment, ignoring the filters. */
  allTotal?: number;
  /** Sum of the matching payments' amounts; only set while filters are active. */
  filteredAmount?: number;
  error?: string;
}> {
  try {
    const {
      page = 1,
      pageSize = 10,
      search,
      bank,
      date,
      sortDir = "desc",
    } = options;
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;
    const searchTerm = search?.trim() ?? "";
    const hasBank = !!bank && bank !== "all";
    const hasDate = !!date;
    const isFiltered = !!searchTerm || hasBank || hasDate;
    const ascending = sortDir === "asc";

    // Filters the database can apply itself (everything except the text search,
    // which also looks inside each payer and so is matched in code below).
    const filtered = (
      columns: string,
      countOptions?: { count: "exact"; head?: boolean },
    ) => {
      let query = supabase
        .from("payments")
        .select(columns, countOptions)
        .eq("business_id", businessId);
      if (hasBank) {
        // A JSON string: an array here would be sent as a Postgres array literal.
        query = query.contains(
          "participants_json",
          JSON.stringify([{ bank_name: bank }]),
        );
      }
      if (hasDate) {
        const { start, end } = zonedDayRange(date!);
        query = query.gte("created_at", start).lte("created_at", end);
      }
      return query;
    };

    const amountOf = (row: {
      total_amount?: number | null;
      order?: { total?: number | null } | { total?: number | null }[] | null;
    }) => {
      const order = Array.isArray(row.order) ? row.order[0] : row.order;
      return Number(row.total_amount ?? order?.total ?? 0);
    };

    let pageRows: Record<string, unknown>[];
    let total: number;
    let filteredAmount: number | undefined;

    if (searchTerm) {
      // Text search: scan the (small) light columns of the matching payments,
      // keep the matches in order, then load only the requested page in full.
      const { data: scan, error: scanError } = await filtered(
        "id, journal_number, phone_number, participants_json, total_amount, order:orders(total)",
      )
        .order("created_at", { ascending })
        .limit(5000);
      if (scanError) throw scanError;

      const matches = ((scan ?? []) as unknown as (Parameters<
        typeof matchesPaymentSearch
      >[0] &
        Parameters<typeof amountOf>[0] & { id: string })[]).filter((row) =>
        matchesPaymentSearch(row, searchTerm),
      );
      total = matches.length;
      filteredAmount = matches.reduce((sum, row) => sum + amountOf(row), 0);

      const pageIds = matches.slice(from, to + 1).map((row) => row.id);
      if (pageIds.length === 0) {
        pageRows = [];
      } else {
        const { data, error } = await supabase
          .from("payments")
          .select("*, order:orders(total)")
          .eq("business_id", businessId)
          .in("id", pageIds);
        if (error) throw error;
        const byId = new Map(
          (data ?? []).map((row) => [row.id as string, row]),
        );
        pageRows = pageIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
      }
    } else {
      const { data, error, count } = await filtered("*, order:orders(total)", {
        count: "exact",
      })
        .order("created_at", { ascending })
        .range(from, to);
      if (error?.code === "PGRST103") {
        // The page is past the last row (a stale link, or rows were deleted):
        // return an empty page with the real count so the caller can step back.
        const { count: matching, error: countError } = await filtered("id", {
          count: "exact",
          head: true,
        });
        if (countError) throw countError;
        pageRows = [];
        total = matching ?? 0;
      } else {
        if (error) throw error;
        pageRows = (data ?? []) as unknown as Record<string, unknown>[];
        total = count ?? 0;
      }

      if (isFiltered) {
        const { data: amounts, error: amountError } = await filtered(
          "total_amount, order:orders(total)",
        ).limit(5000);
        if (amountError) throw amountError;
        filteredAmount = ((amounts ?? []) as unknown as Parameters<
          typeof amountOf
        >[0][]).reduce((sum, row) => sum + amountOf(row), 0);
      }
    }

    let allTotal = total;
    if (isFiltered) {
      const { count, error } = await supabase
        .from("payments")
        .select("id", { count: "exact", head: true })
        .eq("business_id", businessId);
      if (error) throw error;
      allTotal = count ?? 0;
    }

    const normalized = pageRows.map((payment) => {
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
      payments: normalized as unknown as Payment[],
      total,
      allTotal,
      filteredAmount,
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
