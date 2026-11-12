// lib/actions/order/actions.ts
"use server";

import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import {
  CreateOrderDTO,
  MenuSearchResult,
  Order,
  OrderItemDetail,
  TableWithOrder,
  UpdateItemStatusDTO,
  UpdateOrderDTO,
} from "@/lib/types/order";
import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";
import { getTaxSettings, TaxSettings } from "@/lib/actions/settings/actions";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type OrderUpdateItemInput = {
  menu_item_id: string;
  size_id: string;
  quantity: number;
};

type GroupedQuantity = {
  menu_item_id: string;
  size_id: string;
  quantity: number;
};

function makeOrderItemKey(menuItemId: string, sizeId: string): string {
  return `${menuItemId}::${sizeId}`;
}

function createOrderLineId(): string {
  return `line-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function groupInputQuantities(items: OrderUpdateItemInput[]): GroupedQuantity[] {
  const grouped = new Map<string, GroupedQuantity>();

  for (const item of items) {
    if (!item.quantity || item.quantity <= 0) continue;
    const key = makeOrderItemKey(item.menu_item_id, item.size_id);
    const existing = grouped.get(key);
    if (existing) {
      existing.quantity += item.quantity;
      continue;
    }
    grouped.set(key, {
      menu_item_id: item.menu_item_id,
      size_id: item.size_id,
      quantity: item.quantity,
    });
  }

  return [...grouped.values()];
}

/** Returns the business_id for the current user (owner OR waiter). */
export async function getCurrentUserBusinessId(): Promise<string | null> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  // Try owner first
  const { data: businessInfo } = await supabase
    .from("business_information")
    .select("id")
    .eq("user_id", user.id)
    .single();
  if (businessInfo?.id) return businessInfo.id;

  // Fallback: waiter
  const { data: profile } = await supabase
    .from("user_profiles")
    .select("employer_business_id")
    .eq("id", user.id)
    .single();
  return profile?.employer_business_id || null;
}

// ---------------------------------------------------------------------------
// Cache Invalidation Helper
// ---------------------------------------------------------------------------

function invalidateAnalyticsCache(businessId: string) {
  revalidateTag(`revenue-analytics-${businessId}`);
  revalidateTag(`menu-item-analytics-${businessId}`);
  revalidateTag(`peak-hours-analytics-${businessId}`);
  revalidateTag(`item-combinations-analytics-${businessId}`);
}

function invalidateOrderTablesCache(businessId: string) {
  revalidateTag(`order-tables-${businessId}`);
}

// ---------------------------------------------------------------------------
// Search menu items
// ---------------------------------------------------------------------------

export async function searchMenuItems(query: string): Promise<{
  success: boolean;
  results?: MenuSearchResult[];
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();
    let queryBuilder = supabase
      .from("menu_items")
      .select(
        `
        id, name, description, image_url, is_vegetarian, has_multiple_sizes,
        menu_categories!inner(id, name, business_id),
        menu_item_sizes(id, size_name, price, display_order)
      `,
      )
      .eq("menu_categories.business_id", businessId)
      .eq("is_available", true)
      .order("name", { ascending: true })
      .limit(20);

    if (query.trim()) {
      queryBuilder = queryBuilder.ilike("name", `%${query}%`);
    }

    const { data, error } = await queryBuilder;
    if (error) throw error;

    const results: MenuSearchResult[] = (data || []).map((item) => ({
      id: item.id as string,
      name: item.name as string,
      description: (item.description as string | null) ?? undefined,
      image_url: (item.image_url as string | null) ?? undefined,
      is_vegetarian: item.is_vegetarian as boolean,
      has_multiple_sizes: item.has_multiple_sizes as boolean,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      category_name: (item.menu_categories as any)?.name ?? "",
      sizes: ((item.menu_item_sizes as Array<Record<string, unknown>>) || [])
        .sort(
          (a, b) => (a.display_order as number) - (b.display_order as number),
        )
        .map((s) => ({
          id: s.id as string,
          size_name: s.size_name as string,
          price: Number(s.price),
        })),
    }));

    return { success: true, results };
  } catch (error) {
    console.error("Error searching menu items:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Search failed",
    };
  }
}

// ---------------------------------------------------------------------------
// Get all tables with active order status
// ---------------------------------------------------------------------------

export async function getTablesWithOrderStatus(): Promise<{
  success: boolean;
  tables?: TableWithOrder[];
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const getCachedTables = unstable_cache(
      async () => {
        const supabase = supabaseAdmin;
        const { data: tables, error: tablesError } = await supabase
          .from("restaurant_tables")
          .select("*")
          .eq("business_id", businessId)
          .eq("is_active", true)
          .order("table_number", { ascending: true });

        if (tablesError) throw tablesError;

        const tableIds = (tables || []).map((t) => t.id);
        let activeOrders: Order[] = [];

        if (tableIds.length > 0) {
          const { data: orders, error: ordersError } = await supabase
            .from("orders")
            .select("*")
            .eq("business_id", businessId)
            .eq("payment_status", "pending")
            .in("table_id", tableIds);
          if (ordersError) throw ordersError;
          activeOrders = (orders || []) as Order[];
        }

        const tablesWithOrders: TableWithOrder[] = (tables || []).map(
          (table) => ({
            ...table,
            active_order:
              activeOrders.find((o) => o.table_id === table.id) ?? null,
          }),
        );

        // Sort: occupied tables first (oldest order first), then empty tables by table_number
        tablesWithOrders.sort((a, b) => {
          const aOrder = a.active_order;
          const bOrder = b.active_order;
          if (aOrder && bOrder) {
            return (
              new Date(aOrder.created_at).getTime() -
              new Date(bOrder.created_at).getTime()
            );
          }
          if (aOrder) return -1;
          if (bOrder) return 1;
          return (
            Number(a.table_number) - Number(b.table_number) ||
            String(a.table_number).localeCompare(String(b.table_number))
          );
        });

        return { success: true, tables: tablesWithOrders };
      },
      [`order-tables-${businessId}`],
      { revalidate: 10, tags: [`order-tables-${businessId}`] },
    );

    return await getCachedTables();
  } catch (error) {
    console.error("Error fetching tables with order status:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to fetch tables",
    };
  }
}

export async function getOrderPageBootstrap(): Promise<{
  success: boolean;
  tables?: TableWithOrder[];
  taxSettings?: TaxSettings;
  error?: string;
}> {
  try {
    const [tablesResult, taxResult] = await Promise.all([
      getTablesWithOrderStatus(),
      getTaxSettings(),
    ]);

    if (!tablesResult.success) {
      return {
        success: false,
        error: tablesResult.error || "Failed to fetch tables",
      };
    }

    if (!taxResult.success) {
      return {
        success: false,
        error: taxResult.error || "Failed to fetch tax settings",
      };
    }

    return {
      success: true,
      tables: tablesResult.tables || [],
      taxSettings: taxResult.data,
    };
  } catch (error) {
    console.error("Error fetching order bootstrap data:", error);
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to fetch order bootstrap data",
    };
  }
}

// ---------------------------------------------------------------------------
// Get a single order by ID
// ---------------------------------------------------------------------------

export async function getOrder(orderId: string): Promise<{
  success: boolean;
  order?: Order;
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();
    const { data: order, error } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .eq("business_id", businessId)
      .single();

    if (error) throw error;
    return { success: true, order: order as Order };
  } catch (error) {
    console.error("Error fetching order:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to fetch order",
    };
  }
}

// ---------------------------------------------------------------------------
// Get active order for a specific table
// ---------------------------------------------------------------------------

export async function getActiveOrderForTable(tableId: string): Promise<{
  success: boolean;
  order?: Order | null;
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();
    const { data: order, error } = await supabase
      .from("orders")
      .select("*")
      .eq("business_id", businessId)
      .eq("table_id", tableId)
      .eq("payment_status", "pending")
      .maybeSingle();

    if (error) throw error;
    return { success: true, order: order as Order | null };
  } catch (error) {
    console.error("Error fetching active order for table:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to fetch order",
    };
  }
}

// ---------------------------------------------------------------------------
// Create a new order
// ---------------------------------------------------------------------------

export async function createOrder(data: CreateOrderDTO): Promise<{
  success: boolean;
  order?: Order;
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();

    const { data: tableData, error: tableError } = await supabase
      .from("restaurant_tables")
      .select("id")
      .eq("id", data.table_id)
      .eq("business_id", businessId)
      .single();
    if (tableError || !tableData)
      return { success: false, error: "Invalid table" };

    const { data: existingOrder } = await supabase
      .from("orders")
      .select("id")
      .eq("table_id", data.table_id)
      .eq("payment_status", "pending")
      .maybeSingle();
    if (existingOrder) {
      return {
        success: false,
        error: "This table already has an active order. Use edit instead.",
      };
    }

    const built = await buildOrderItems(supabase, businessId, data.items);
    if (!built.success || !built.items)
      return { success: false, error: built.error };

    const subtotal = built.items.reduce((sum, i) => sum + i.subtotal, 0);
    const gstRate = data.gst_rate ?? 0;
    const serviceChargeRate = data.service_charge_rate ?? 0;
    const total =
      subtotal +
      subtotal * (gstRate / 100) +
      subtotal * (serviceChargeRate / 100);

    const { data: order, error: orderError } = await supabase
      .from("orders")
      .insert({
        business_id: businessId,
        table_id: data.table_id,
        items: built.items,
        special_note: data.special_note || null,
        subtotal,
        gst_rate: gstRate,
        service_charge_rate: serviceChargeRate,
        total,
        payment_status: "pending",
      })
      .select()
      .single();

    if (orderError) throw orderError;

    revalidatePath("/owner-dashboard/order");
    invalidateOrderTablesCache(businessId);
    invalidateAnalyticsCache(businessId);
    notifyAnalyticsUpdate(businessId);
    return { success: true, order: order as Order };
  } catch (error) {
    console.error("Error creating order:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to create order",
    };
  }
}

// ---------------------------------------------------------------------------
// Update an existing pending order (edit flow)
// ---------------------------------------------------------------------------

export async function updateOrder(
  orderId: string,
  data: UpdateOrderDTO,
): Promise<{ success: boolean; order?: Order; error?: string }> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();
    const { data: existingOrder, error: fetchError } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .eq("business_id", businessId)
      .single();

    if (fetchError || !existingOrder)
      return { success: false, error: "Order not found" };
    if (existingOrder.payment_status !== "pending") {
      return { success: false, error: "Cannot update a completed order" };
    }

    let items = existingOrder.items as OrderItemDetail[];
    if (data.items) {
      const requestedItems = groupInputQuantities(data.items);
      const oldItems = existingOrder.items as OrderItemDetail[];

      // Non-pending lines are immutable order history. They cannot be removed
      // or reduced via edit mode; new demand should appear as new pending work.
      const lockedItems = oldItems.filter((item) => item.status !== "pending");
      const lockedQtyByKey = new Map<string, number>();
      for (const locked of lockedItems) {
        const key = makeOrderItemKey(locked.menu_item_id, locked.size_id);
        lockedQtyByKey.set(key, (lockedQtyByKey.get(key) ?? 0) + locked.quantity);
      }

      const requestedQtyByKey = new Map<string, number>();
      const requestedOrderKeys: string[] = [];
      for (const req of requestedItems) {
        const key = makeOrderItemKey(req.menu_item_id, req.size_id);
        requestedQtyByKey.set(key, req.quantity);
        requestedOrderKeys.push(key);
      }

      // Server-side guard: progressed items cannot be cancelled/reduced.
      for (const [key, lockedQty] of lockedQtyByKey.entries()) {
        const desiredQty = requestedQtyByKey.get(key) ?? 0;
        if (desiredQty < lockedQty) {
          return {
            success: false,
            error:
              "Cannot remove items that are already preparing, ready, or served.",
          };
        }
      }

      const oldSnapshotByKey = new Map<
        string,
        { item_name: string; size_name: string; unit_price: number }
      >();
      const oldPendingLineIdByKey = new Map<string, string>();
      for (const oldItem of oldItems) {
        const key = makeOrderItemKey(oldItem.menu_item_id, oldItem.size_id);
        if (!oldSnapshotByKey.has(key)) {
          oldSnapshotByKey.set(key, {
            item_name: oldItem.item_name,
            size_name: oldItem.size_name,
            unit_price: oldItem.unit_price,
          });
        }
        if (
          oldItem.status === "pending" &&
          oldItem.line_id &&
          !oldPendingLineIdByKey.has(key)
        ) {
          oldPendingLineIdByKey.set(key, oldItem.line_id);
        }
      }

      // Fetch current menu snapshots for requested keys so newly-added pending
      // lines use up-to-date display data and pricing.
      const uniqueSizeIds = [...new Set(requestedItems.map((i) => i.size_id))];
      const uniqueItemIds = [
        ...new Set(requestedItems.map((i) => i.menu_item_id)),
      ];

      const snapshotByKey = new Map<
        string,
        { item_name: string; size_name: string; unit_price: number }
      >();

      if (uniqueSizeIds.length > 0) {
        const { data: sizeRows, error: sizeError } = await supabase
          .from("menu_item_sizes")
          .select("id, item_id, size_name, price, menu_items(name)")
          .in("id", uniqueSizeIds)
          .in("item_id", uniqueItemIds);

        if (sizeError) {
          return { success: false, error: "Failed to validate order items" };
        }

        for (const row of (sizeRows ?? []) as Array<Record<string, unknown>>) {
          const menuItemId = row.item_id as string;
          const sizeId = row.id as string;
          const key = makeOrderItemKey(menuItemId, sizeId);
          snapshotByKey.set(key, {
            item_name:
              ((row.menu_items as Record<string, unknown> | null)?.name as
                | string
                | undefined) ?? "Unknown",
            size_name: row.size_name as string,
            unit_price: Number(row.price),
          });
        }
      }

      // Keep all progressed lines unchanged, then append editable pending lines.
      const nextItems: OrderItemDetail[] = lockedItems.map((item) => ({ ...item }));
      for (const key of requestedOrderKeys) {
        const desiredQty = requestedQtyByKey.get(key) ?? 0;
        const lockedQty = lockedQtyByKey.get(key) ?? 0;
        const pendingQty = desiredQty - lockedQty;
        if (pendingQty <= 0) continue;

        const snapshot = snapshotByKey.get(key) ?? oldSnapshotByKey.get(key);
        if (!snapshot) {
          return {
            success: false,
            error: "One or more selected items are no longer available.",
          };
        }

        const [menu_item_id, size_id] = key.split("::");
        nextItems.push({
          line_id: oldPendingLineIdByKey.get(key) ?? createOrderLineId(),
          menu_item_id,
          size_id,
          item_name: snapshot.item_name,
          size_name: snapshot.size_name,
          unit_price: snapshot.unit_price,
          quantity: pendingQty,
          subtotal: snapshot.unit_price * pendingQty,
          status: "pending",
        });
      }

      items = nextItems;
    }

    const subtotal = items.reduce((sum, i) => sum + i.subtotal, 0);
    const gstRate = data.gst_rate ?? existingOrder.gst_rate ?? 0;
    const serviceChargeRate =
      data.service_charge_rate ?? existingOrder.service_charge_rate ?? 0;
    const total =
      subtotal +
      subtotal * (gstRate / 100) +
      subtotal * (serviceChargeRate / 100);

    const { data: updatedOrder, error: updateError } = await supabase
      .from("orders")
      .update({
        items,
        special_note:
          data.special_note !== undefined
            ? data.special_note
            : existingOrder.special_note,
        subtotal,
        gst_rate: gstRate,
        service_charge_rate: serviceChargeRate,
        total,
        updated_at: new Date().toISOString(),
      })
      .eq("id", orderId)
      .eq("business_id", businessId)
      .select()
      .single();

    if (updateError) throw updateError;

    revalidatePath("/owner-dashboard/order");
    invalidateOrderTablesCache(businessId);
    invalidateAnalyticsCache(businessId);
    notifyAnalyticsUpdate(businessId);
    return { success: true, order: updatedOrder as Order };
  } catch (error) {
    console.error("Error updating order:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to update order",
    };
  }
}

// ---------------------------------------------------------------------------
// Update only tax rates (owner adjusts GST / service charge in summary view)
// ---------------------------------------------------------------------------

export async function updateOrderTaxRates(
  orderId: string,
  gstRate: number,
  serviceChargeRate: number,
): Promise<{ success: boolean; order?: Order; error?: string }> {
  return updateOrder(orderId, {
    gst_rate: gstRate,
    service_charge_rate: serviceChargeRate,
  });
}

// ---------------------------------------------------------------------------
// Switch active order to another table (owner/waiter)
// ---------------------------------------------------------------------------

export async function switchOrderTable(
  orderId: string,
  targetTableId: string,
): Promise<{ success: boolean; order?: Order; error?: string }> {
  try {
    if (!orderId || !targetTableId) {
      return { success: false, error: "Order and target table are required" };
    }

    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { success: false, error: "User not authenticated" };

    const { data: userProfile, error: userError } = await supabase
      .from("user_profiles")
      .select("role")
      .eq("id", user.id)
      .single();

    if (userError || !userProfile) {
      return { success: false, error: "Unable to resolve user role" };
    }

    const userRole = userProfile.role as
      | "restaurant-owner"
      | "waiter"
      | "kitchen";

    if (userRole === "kitchen") {
      return {
        success: false,
        error: "Kitchen staff cannot switch tables",
      };
    }

    const { data: existingOrder, error: orderError } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .eq("business_id", businessId)
      .single();

    if (orderError || !existingOrder) {
      return { success: false, error: "Order not found" };
    }

    if (existingOrder.payment_status !== "pending") {
      return { success: false, error: "Only active orders can be moved" };
    }

    if (existingOrder.table_id === targetTableId) {
      return { success: false, error: "Order is already on that table" };
    }

    const { data: targetTable, error: tableError } = await supabase
      .from("restaurant_tables")
      .select("id, is_active")
      .eq("id", targetTableId)
      .eq("business_id", businessId)
      .single();

    if (tableError || !targetTable) {
      return { success: false, error: "Target table not found" };
    }

    if (!targetTable.is_active) {
      return { success: false, error: "Target table is inactive" };
    }

    const { data: targetActiveOrder } = await supabase
      .from("orders")
      .select("id")
      .eq("business_id", businessId)
      .eq("table_id", targetTableId)
      .eq("payment_status", "pending")
      .maybeSingle();

    if (targetActiveOrder) {
      return {
        success: false,
        error: "Target table is already occupied",
      };
    }

    const { data: updatedOrder, error: updateError } = await supabase
      .from("orders")
      .update({
        table_id: targetTableId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", orderId)
      .eq("business_id", businessId)
      .eq("payment_status", "pending")
      .select()
      .single();

    if (updateError) {
      // Unique index violations (if present) are surfaced as a graceful conflict.
      if (updateError.code === "23505") {
        return {
          success: false,
          error: "Target table is already occupied",
        };
      }
      throw updateError;
    }

    revalidatePath("/owner-dashboard/order");
    return { success: true, order: updatedOrder as Order };
  } catch (error) {
    console.error("Error switching order table:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to switch table",
    };
  }
}

// ---------------------------------------------------------------------------
// Complete payment
// ---------------------------------------------------------------------------

export async function completePayment(orderId: string): Promise<{
  success: boolean;
  order?: Order;
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();
    const { data: existingOrder, error: fetchError } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .eq("business_id", businessId)
      .single();

    if (fetchError || !existingOrder)
      return { success: false, error: "Order not found" };
    if (existingOrder.payment_status === "completed") {
      return { success: false, error: "Payment already completed" };
    }

    const { data: completedOrder, error: updateError } = await supabase
      .from("orders")
      .update({
        payment_status: "completed",
        updated_at: new Date().toISOString(),
      })
      .eq("id", orderId)
      .eq("business_id", businessId)
      .select()
      .single();

    if (updateError) throw updateError;

    revalidatePath("/owner-dashboard/order");
    invalidateOrderTablesCache(businessId);
    invalidateAnalyticsCache(businessId);
    notifyAnalyticsUpdate(businessId);
    return { success: true, order: completedOrder as Order };
  } catch (error) {
    console.error("Error completing payment:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to complete payment",
    };
  }
}

// ---------------------------------------------------------------------------
// Update item status (pending → preparing → served)
// ---------------------------------------------------------------------------

export async function updateItemStatus(
  data: UpdateItemStatusDTO,
): Promise<{ success: boolean; order?: Order; error?: string }> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();

    // Fetch the order
    const { data: existingOrder, error: fetchError } = await supabase
      .from("orders")
      .select("*")
      .eq("id", data.order_id)
      .eq("business_id", businessId)
      .single();

    if (fetchError || !existingOrder)
      return { success: false, error: "Order not found" };

    // Only allow status updates on pending orders
    if (existingOrder.payment_status !== "pending") {
      return {
        success: false,
        error: "Cannot update item status on a completed order",
      };
    }

    // Resolve the current user's role for permission enforcement
    const {
      data: { user },
    } = await supabase.auth.getUser();
    const { data: userProfile } = user
      ? await supabase
          .from("user_profiles")
          .select("role")
          .eq("id", user.id)
          .single()
      : { data: null };
    const userRole = (userProfile?.role ?? "restaurant-owner") as
      | "restaurant-owner"
      | "waiter"
      | "kitchen";

    // Find the item first so we can check its current status.
    // Prefer stable line_id (supports multiple lines for the same item/size).
    const items = existingOrder.items as OrderItemDetail[];
    let itemIndex = -1;

    if (data.line_id) {
      itemIndex = items.findIndex((item) => item.line_id === data.line_id);
    }

    if (itemIndex === -1) {
      // Legacy fallback for older clients/orders that do not pass line_id.
      const preferredCurrentStatus =
        data.status === "preparing"
          ? "pending"
          : data.status === "ready"
            ? "preparing"
            : data.status === "served"
              ? "ready"
              : null;

      if (preferredCurrentStatus) {
        itemIndex = items.findIndex(
          (item) =>
            item.menu_item_id === data.menu_item_id &&
            item.size_id === data.size_id &&
            item.status === preferredCurrentStatus,
        );
      }
    }

    if (itemIndex === -1) {
      itemIndex = items.findIndex(
        (item) =>
          item.menu_item_id === data.menu_item_id &&
          item.size_id === data.size_id,
      );
    }

    if (itemIndex === -1) {
      return { success: false, error: "Item not found in order" };
    }

    const currentStatus = items[itemIndex].status;

    // ── Role enforcement ─────────────────────────────────────────────────────
    if (userRole === "kitchen") {
      // Kitchen can only advance items to preparing or ready
      if (!["preparing", "ready"].includes(data.status)) {
        return {
          success: false,
          error: "Kitchen staff can only set items to preparing or ready",
        };
      }
    } else if (userRole === "waiter") {
      // Waiters can only mark an item as served, and only once it is ready
      if (data.status !== "served") {
        return {
          success: false,
          error: "Waiters can only mark items as served",
        };
      }
      if (currentStatus !== "ready") {
        return {
          success: false,
          error: "Item must be marked ready by the kitchen before serving",
        };
      }
    }
    // Owner: no restrictions

    // Update the status
    const now = new Date().toISOString();
    items[itemIndex].status = data.status;

    // Track timestamps for status changes
    if (data.status === "preparing") {
      items[itemIndex].preparing_started_at = now;
    } else if (data.status === "served") {
      items[itemIndex].served_at = now;
    }

    // Save back to database
    const { data: updatedOrder, error: updateError } = await supabase
      .from("orders")
      .update({
        items,
        updated_at: new Date().toISOString(),
      })
      .eq("id", data.order_id)
      .eq("business_id", businessId)
      .select()
      .single();

    if (updateError) throw updateError;

    revalidatePath("/owner-dashboard/order");
    invalidateOrderTablesCache(businessId);
    invalidateAnalyticsCache(businessId);
    notifyAnalyticsUpdate(businessId);
    return { success: true, order: updatedOrder as Order };
  } catch (error) {
    console.error("Error updating item status:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to update item status",
    };
  }
}

// ---------------------------------------------------------------------------
// Internal: snapshot helper
// ---------------------------------------------------------------------------

async function buildOrderItems(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  businessId: string,
  items: Array<{ menu_item_id: string; size_id: string; quantity: number }>,
): Promise<{ success: boolean; items?: OrderItemDetail[]; error?: string }> {
  // Every item must be on this business's own menu; sizes are looked up by id below
  const itemIds = [...new Set(items.map((i) => i.menu_item_id))];
  const { data: ownItems } = await supabase
    .from("menu_items")
    .select("id, menu_categories!inner(business_id)")
    .in("id", itemIds)
    .eq("menu_categories.business_id", businessId);
  if ((ownItems?.length ?? 0) !== itemIds.length) {
    return { success: false, error: "One or more items are not on your menu" };
  }

  const result: OrderItemDetail[] = [];
  for (const item of items) {
    const { data: sizeData, error: sizeError } = await supabase
      .from("menu_item_sizes")
      .select("id, size_name, price, menu_items(id, name)")
      .eq("id", item.size_id)
      .eq("item_id", item.menu_item_id)
      .single();

    if (sizeError || !sizeData) {
      return {
        success: false,
        error: `Could not find size for item ${item.menu_item_id}`,
      };
    }

    const unitPrice = Number(sizeData.price);
    result.push({
      line_id: createOrderLineId(),
      menu_item_id: item.menu_item_id,
      size_id: item.size_id,
      item_name:
        ((sizeData.menu_items as Record<string, unknown>)?.name as string) ??
        "Unknown",
      size_name: sizeData.size_name,
      unit_price: unitPrice,
      quantity: item.quantity,
      subtotal: unitPrice * item.quantity,
      status: "pending", // Initial status
    });
  }
  return { success: true, items: result };
}
