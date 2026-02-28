// lib/actions/order/actions.ts
"use server";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  CreateOrderDTO,
  Order,
  OrderItemDetail,
  OrderItemMinimal,
  UpdateOrderDTO,
} from "@/lib/types/order";
import { revalidatePath } from "next/cache";

// Helper function to get business_id for the current user
async function getCurrentUserBusinessId(): Promise<string | null> {
  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;

  const { data: businessInfo } = await supabase
    .from("business_information")
    .select("id")
    .eq("user_id", user.id)
    .single();

  return businessInfo?.id || null;
}

// Helper function to calculate order details
async function calculateOrderDetails(
  items: Array<{
    menu_item_id: string;
    size_id: string;
    quantity: number;
    modifiers?: string[];
  }>,
): Promise<{
  success: boolean;
  orderItems?: OrderItemDetail[];
  error?: string;
}> {
  try {
    const supabase = await createSupabaseServerClient();
    const orderItems: OrderItemDetail[] = [];

    for (const item of items) {
      // Fetch the price from menu_item_sizes
      const { data: sizeData, error: sizeError } = await supabase
        .from("menu_item_sizes")
        .select("price")
        .eq("id", item.size_id)
        .eq("item_id", item.menu_item_id)
        .single();

      if (sizeError || !sizeData) {
        return {
          success: false,
          error: `Invalid size for menu item ${item.menu_item_id}`,
        };
      }

      const unitPrice = Number(sizeData.price);
      const subtotal = unitPrice * item.quantity;

      orderItems.push({
        menu_item_id: item.menu_item_id,
        size_id: item.size_id,
        unit_price: unitPrice,
        quantity: item.quantity,
        subtotal: subtotal,
        modifiers: item.modifiers || [],
      });
    }

    return { success: true, orderItems };
  } catch (error) {
    console.error("Error calculating order details:", error);
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to calculate order details",
    };
  }
}

// Create a new order
export async function createOrder(data: CreateOrderDTO): Promise<{
  success: boolean;
  order?: Order;
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) {
      return { success: false, error: "Business not found" };
    }

    const supabase = await createSupabaseServerClient();

    // Verify table belongs to this business
    const { data: tableData, error: tableError } = await supabase
      .from("restaurant_tables")
      .select("id")
      .eq("id", data.table_id)
      .eq("business_id", businessId)
      .single();

    if (tableError || !tableData) {
      return { success: false, error: "Invalid table" };
    }

    // Calculate order items with prices
    const calculationResult = await calculateOrderDetails(data.items);
    if (!calculationResult.success || !calculationResult.orderItems) {
      return {
        success: false,
        error: calculationResult.error || "Failed to calculate order",
      };
    }

    // Calculate total
    const itemsTotal = calculationResult.orderItems.reduce(
      (sum, item) => sum + item.subtotal,
      0,
    );
    const tax = data.tax || 0;
    const total = itemsTotal + tax;

    // Create order
    const { data: order, error: orderError } = await supabase
      .from("orders")
      .insert({
        business_id: businessId,
        table_id: data.table_id,
        items: calculationResult.orderItems,
        tax: tax,
        total: total,
        payment_status: "pending",
      })
      .select()
      .single();

    if (orderError) throw orderError;

    revalidatePath("/owner-dashboard/order");
    return { success: true, order };
  } catch (error) {
    console.error("Error creating order:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to create order",
    };
  }
}

// Update an existing order (only if payment_status is pending)
export async function updateOrder(
  orderId: string,
  data: UpdateOrderDTO,
): Promise<{
  success: boolean;
  order?: Order;
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) {
      return { success: false, error: "Business not found" };
    }

    const supabase = await createSupabaseServerClient();

    // Check if order exists and belongs to this business
    const { data: existingOrder, error: fetchError } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .eq("business_id", businessId)
      .single();

    if (fetchError || !existingOrder) {
      return { success: false, error: "Order not found" };
    }

    // Only allow updates if payment is pending
    if (existingOrder.payment_status !== "pending") {
      return {
        success: false,
        error: "Cannot update order after payment completion",
      };
    }

    // If items are being updated, recalculate everything
    if (data.items) {
      const calculationResult = await calculateOrderDetails(data.items);
      if (!calculationResult.success || !calculationResult.orderItems) {
        return {
          success: false,
          error: calculationResult.error || "Failed to calculate order",
        };
      }

      const itemsTotal = calculationResult.orderItems.reduce(
        (sum, item) => sum + item.subtotal,
        0,
      );
      const tax = data.tax !== undefined ? data.tax : existingOrder.tax;
      const total = itemsTotal + tax;

      const { data: updatedOrder, error: updateError } = await supabase
        .from("orders")
        .update({
          items: calculationResult.orderItems,
          tax: tax,
          total: total,
          updated_at: new Date().toISOString(),
        })
        .eq("id", orderId)
        .select()
        .single();

      if (updateError) throw updateError;

      revalidatePath("/owner-dashboard/order");
      return { success: true, order: updatedOrder };
    }

    // If only tax is being updated
    if (data.tax !== undefined) {
      const itemsTotal = (existingOrder.items as OrderItemDetail[]).reduce(
        (sum, item) => sum + item.subtotal,
        0,
      );
      const total = itemsTotal + data.tax;

      const { data: updatedOrder, error: updateError } = await supabase
        .from("orders")
        .update({
          tax: data.tax,
          total: total,
          updated_at: new Date().toISOString(),
        })
        .eq("id", orderId)
        .select()
        .single();

      if (updateError) throw updateError;

      revalidatePath("/owner-dashboard/order");
      return { success: true, order: updatedOrder };
    }

    return { success: true, order: existingOrder };
  } catch (error) {
    console.error("Error updating order:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to update order",
    };
  }
}

// Get order by ID
export async function getOrder(orderId: string): Promise<{
  success: boolean;
  order?: Order;
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) {
      return { success: false, error: "Business not found" };
    }

    const supabase = await createSupabaseServerClient();

    const { data: order, error: fetchError } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .eq("business_id", businessId)
      .single();

    if (fetchError || !order) {
      return { success: false, error: "Order not found" };
    }

    return { success: true, order };
  } catch (error) {
    console.error("Error fetching order:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to fetch order",
    };
  }
}

// Complete payment and archive order details
export async function completePayment(orderId: string): Promise<{
  success: boolean;
  order?: Order;
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) {
      return { success: false, error: "Business not found" };
    }

    const supabase = await createSupabaseServerClient();

    // Get the order
    const { data: existingOrder, error: fetchError } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .eq("business_id", businessId)
      .single();

    if (fetchError || !existingOrder) {
      return { success: false, error: "Order not found" };
    }

    // Check if already completed
    if (existingOrder.payment_status === "completed") {
      return { success: false, error: "Payment already completed" };
    }

    // Convert detailed items to minimal format
    const minimalItems: OrderItemMinimal[] = (
      existingOrder.items as OrderItemDetail[]
    ).map((item) => ({
      menu_item_id: item.menu_item_id,
      quantity: item.quantity,
    }));

    // Update order: mark as completed and replace items with minimal data
    const { data: completedOrder, error: updateError } = await supabase
      .from("orders")
      .update({
        items: minimalItems,
        payment_status: "completed",
        updated_at: new Date().toISOString(),
      })
      .eq("id", orderId)
      .select()
      .single();

    if (updateError) throw updateError;

    revalidatePath("/owner-dashboard/order");
    return { success: true, order: completedOrder };
  } catch (error) {
    console.error("Error completing payment:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to complete payment",
    };
  }
}
