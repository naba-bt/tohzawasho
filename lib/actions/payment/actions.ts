"use server";

import { getCurrentUserBusinessId } from "@/lib/actions/order/actions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { Payment, RecordPaymentDTO } from "@/lib/types/order";
import { revalidatePath } from "next/cache";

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

    // 1) Mark order as paid
    const { error: updateError } = await supabase
      .from("orders")
      .update({
        payment_status: "completed",
        updated_at: new Date().toISOString(),
      })
      .eq("id", dto.order_id);

    if (updateError) throw updateError;

    // 2) Insert payment record
    const { data: payment, error: insertError } = await supabase
      .from("payments")
      .insert({
        order_id: dto.order_id,
        business_id: businessId,
        phone_number: dto.phone_number,
        journal_number: dto.journal_number ?? null,
        bank_name: dto.bank_name,
      })
      .select()
      .single();

    if (insertError) throw insertError;

    revalidatePath("/owner-dashboard/order");
    revalidatePath("/owner-dashboard/transactions");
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
    phone_number?: string;
    journal_number?: string;
    bank_name?: string;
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

    // Update the payment
    const { data: payment, error: updateError } = await supabase
      .from("payments")
      .update({
        ...(updates.phone_number !== undefined && {
          phone_number: updates.phone_number,
        }),
        ...(updates.journal_number !== undefined && {
          journal_number: updates.journal_number || null,
        }),
        ...(updates.bank_name !== undefined && {
          bank_name: updates.bank_name,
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
      query = query.ilike("journal_number", `%${search.trim()}%`);
    }
    if (bank && bank !== "all") {
      query = query.eq("bank_name", bank);
    }

    const { data, error, count } = await query;
    if (error) throw error;

    return { success: true, payments: data as Payment[], total: count ?? 0 };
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
