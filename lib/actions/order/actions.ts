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
import { compareTableNumbers } from "@/lib/utils/table-sort";
import { checkItemsOrderable } from "@/lib/menu/availability";
import {
  getCurrentUserBusinessId,
  getCurrentUserContext,
} from "@/lib/auth/business";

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

function clampRate(value: unknown): number {
  const rate = Number(value ?? 0);
  if (!Number.isFinite(rate)) return 0;
  return Math.min(100, Math.max(0, rate));
}

// GST and service charge always come from the restaurant's own settings, never from the caller:
// a request body (or a stale page) must not be able to change what an order is charged.
async function getBusinessTaxRates(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  businessId: string,
): Promise<
  | { success: true; gstRate: number; serviceChargeRate: number }
  | { success: false; error: string }
> {
  const { data, error } = await supabase
    .from("business_information")
    .select("gst_rate, service_charge_rate")
    .eq("id", businessId)
    .single();

  // Fail closed: without the settings we do not guess a rate.
  if (error || !data) {
    return { success: false, error: "Could not read the restaurant's tax settings" };
  }
  return {
    success: true,
    gstRate: clampRate(data.gst_rate),
    serviceChargeRate: clampRate(data.service_charge_rate),
  };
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


// ---------------------------------------------------------------------------
// Cache Invalidation Helper
// ---------------------------------------------------------------------------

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
          return compareTableNumbers(a.table_number, b.table_number);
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

// lib/auth/business.ts is not a server-actions module, so client components
// (the dashboard's realtime subscription) reach the business id through this.
export async function getBusinessIdForClient(): Promise<string | null> {
  return getCurrentUserBusinessId();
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
      .eq("is_active", true)
      .is("archived_at", null)
      .single();
    // An inactive or archived table is hidden from the order page, so an order created on it
    // (stale page, direct call) could not be viewed or paid.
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

    const rates = await getBusinessTaxRates(supabase, businessId);
    if (!rates.success) return { success: false, error: rates.error };

    const subtotal = built.items.reduce((sum, i) => sum + i.subtotal, 0);
    const gstRate = rates.gstRate;
    const serviceChargeRate = rates.serviceChargeRate;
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

      // New demand (a new line, or a higher quantity than the order already holds) must be an
      // item on this menu that is not sold out. Lines the order already holds can stay as they
      // are, so an item that sold out after it was ordered does not block editing the rest.
      const oldQtyByKey = new Map<string, number>();
      for (const oldItem of oldItems) {
        const key = makeOrderItemKey(oldItem.menu_item_id, oldItem.size_id);
        oldQtyByKey.set(key, (oldQtyByKey.get(key) ?? 0) + oldItem.quantity);
      }
      const newDemandItemIds = requestedItems
        .filter(
          (req) =>
            req.quantity >
            (oldQtyByKey.get(makeOrderItemKey(req.menu_item_id, req.size_id)) ??
              0),
        )
        .map((req) => req.menu_item_id);
      const orderable = await checkItemsOrderable(
        supabase,
        businessId,
        newDemandItemIds,
      );
      if (!orderable.ok) return { success: false, error: orderable.error };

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

    // An edit of the lines is priced at the restaurant's current rates (as the order page always
    // did); a note-only edit keeps the rates the order already has. The caller's values are ignored.
    let gstRate: number = existingOrder.gst_rate ?? 0;
    let serviceChargeRate: number = existingOrder.service_charge_rate ?? 0;
    if (data.items) {
      const rates = await getBusinessTaxRates(supabase, businessId);
      if (!rates.success) return { success: false, error: rates.error };
      gstRate = rates.gstRate;
      serviceChargeRate = rates.serviceChargeRate;
    }

    const subtotal = items.reduce((sum, i) => sum + i.subtotal, 0);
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

    const userContext = await getCurrentUserContext();
    if (!userContext) return { success: false, error: "User not authenticated" };
    if (!userContext.role) {
      return { success: false, error: "Unable to resolve user role" };
    }

    const userRole = userContext.role as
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

    // The role comes from the per-request user context (no extra auth round trip).
    // A role that cannot be read, or that this flow does not know, gets no
    // permissions at all rather than being treated as the owner.
    const userRole = (await getCurrentUserContext())?.role;
    if (
      userRole !== "restaurant-owner" &&
      userRole !== "waiter" &&
      userRole !== "kitchen"
    ) {
      return { success: false, error: "Unable to resolve user role" };
    }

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
  // Every item must be on this business's own menu and not sold out; sizes are looked up by id
  // below. This is the authoritative check: the customer and staff screens only mirror it.
  const orderable = await checkItemsOrderable(
    supabase,
    businessId,
    items.map((i) => i.menu_item_id),
  );
  if (!orderable.ok) return { success: false, error: orderable.error };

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
