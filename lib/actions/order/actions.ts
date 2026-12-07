// lib/actions/order/actions.ts
"use server";

import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import {
  CreateOrderDTO,
  MenuSearchResult,
  Order,
  TableWithOrder,
  UpdateItemStatusDTO,
  UpdateOrderDTO,
} from "@/lib/types/order";
import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";
import { compareTableNumbers } from "@/lib/utils/table-sort";
import { checkItemsOrderable } from "@/lib/menu/availability";
import { requirePermission } from "@/lib/auth/roles";
import {
  cleanNote,
  editStaffOrder,
  lineKey,
  lookupStaffReplay,
  placeStaffOrder,
  marksNewToGo,
  readOrderLines,
  setLineStatus,
  type LineSnapshot,
  type NewLine,
} from "@/lib/orders/service";
import { randomUUID } from "node:crypto";
import { readBillSince } from "@/lib/orders/bill-since";
import { withTransaction } from "@/lib/db";
import { auditContextFrom } from "@/lib/audit/context";
import { recordAudit, recordAuditAfter } from "@/lib/audit/record";
import { takeawayEnabled } from "@/lib/billing/switches";
import { readBillHosts } from "@/lib/orders/bill-host";
import { billMoveBlocked } from "@/lib/sessions/next-group";
import { byBillAge } from "@/lib/utils/table-bills";
import { userError } from "@/lib/audit/user-error";
import { cleanTakeawayInput } from "@/lib/orders/takeaway";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type OrderUpdateItemInput = {
  menu_item_id: string;
  size_id: string;
  quantity: number;
  to_go?: boolean;
};

const TAKEAWAY_OFF = "Takeaway orders are switched off.";

type GroupedQuantity = {
  menu_item_id: string;
  size_id: string;
  quantity: number;
  to_go?: boolean;
};

// The screen sends a key with each place-order press so a retry after a lost answer returns the first
// order instead of failing or creating a second one. Without a usable key the server makes one.
function usableRequestId(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(value)
    ? value
    : `staff-${randomUUID()}`;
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
    const key = lineKey(item.menu_item_id, item.size_id, item.to_go === true);
    const existing = grouped.get(key);
    if (existing) {
      existing.quantity += item.quantity;
      continue;
    }
    grouped.set(key, {
      menu_item_id: item.menu_item_id,
      size_id: item.size_id,
      quantity: item.quantity,
      ...(item.to_go === true ? { to_go: true } : {}),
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
    const access = await requirePermission("order:view");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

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
      .eq("is_hidden", false)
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
      error: await userError(error, "Search failed"),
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
    // Every restaurant role may see the tables; the check comes before the cache, which is keyed by restaurant.
    const access = await requirePermission("order:view");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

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
          // each bill's "since" time, for the card's label (plan next-party 3.1, D29)
          const since = await readBillSince(businessId, activeOrders.map((o) => o.id));
          const hosts = await readBillHosts(businessId, activeOrders.map((o) => o.id));
          activeOrders = activeOrders.map((o) => ({ ...o, since: since.get(o.id) ?? null, host_name: hosts.get(o.id) ?? null }));
        }

        // Every unpaid bill per table, oldest first (plan next-party 6.1): `active_order` is the oldest, so a table
        // with two bills never shows whichever one the database happened to return first.
        const byAge = byBillAge;
        const tablesWithOrders: TableWithOrder[] = (tables || []).map((table) => {
          const bills = activeOrders.filter((o) => o.table_id === table.id).sort(byAge);
          return { ...table, active_orders: bills, active_order: bills[0] ?? null };
        });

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
      error: await userError(error, "Failed to fetch tables"),
    };
  }
}

// lib/auth/business.ts is not a server-actions module, so client components
// (the dashboard's realtime subscription) reach the business id through this.
export async function getBusinessIdForClient(): Promise<string | null> {
  const access = await requirePermission("order:view");
  return access.ok ? access.businessId : null;
}

export async function getOrderPageBootstrap(): Promise<{
  success: boolean;
  tables?: TableWithOrder[];
  error?: string;
}> {
  try {
    // Only the tables: GST and service charge are read from the restaurant's settings on the
    // server when an order is saved, so the page no longer needs them.
    const tablesResult = await getTablesWithOrderStatus();

    if (!tablesResult.success) {
      return {
        success: false,
        error: tablesResult.error || "Failed to fetch tables",
      };
    }

    return {
      success: true,
      tables: tablesResult.tables || [],
    };
  } catch (error) {
    console.error("Error fetching order bootstrap data:", error);
    return {
      success: false,
      error:
        await userError(error, "Failed to fetch order bootstrap data"),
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
    const access = await requirePermission("order:view");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const supabase = await createSupabaseServerClient();
    const { data: order, error } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .eq("business_id", businessId)
      .single();

    if (error) throw error;
    const found = { ...(order as Order) };
    // The customer's phone and the delivery place are for the people who hand a takeaway over, not the kitchen or the bar
    // (the same rule as getTakeaways and the live stream); both see an order's id on their screens.
    if (access.role === "kitchen" || access.role === "bar") {
      delete (found as unknown as Record<string, unknown>).customer_phone;
      delete (found as unknown as Record<string, unknown>).delivery_location;
    }
    return { success: true, order: found };
  } catch (error) {
    console.error("Error fetching order:", error);
    return {
      success: false,
      error: await userError(error, "Failed to fetch order"),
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
    // Staff ordering: the owner, an admin, or a waiter where the restaurant has one (order:create). Never
    // kitchen, never an unknown or future role.
    const access = await requirePermission("order:create");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    // A dish may be added already preparing, ready or served (a wrong plate eaten at another table): the owner only.
    const startError = await checkStartStatuses(data.items.map((item) => item.status));
    if (startError) return { success: false, error: startError };
    if (data.items.some((item) => item.to_go) && !takeawayEnabled()) return { success: false, error: TAKEAWAY_OFF };

    // A retry of a request that already succeeded (the answer was lost) gets the first order back.
    // This comes before every other check: the table now has an active order (this one), and a dish
    // may have sold out since. The same key with a different order is refused.
    const clientRequestId = usableRequestId(data.client_request_id);
    if (data.client_request_id) {
      const noteChecks = data.items.map((item) => cleanNote(item.note));
      if (noteChecks.every((n) => n.ok)) {
        const replay = await lookupStaffReplay({
          businessId,
          userId: access.userId,
          tableId: data.table_id,
          lines: data.items.map((item, i) => ({
            menu_item_id: item.menu_item_id,
            size_id: item.size_id,
            quantity: item.quantity,
            note: (noteChecks[i] as { ok: true; note: string | null }).note,
            status: item.status,
            ...(item.to_go ? { to_go: true } : {}),
            item_name: "",
            size_name: "",
            unit_price: 0,
          })),
          specialNote: data.special_note || null,
          clientRequestId,
        });
        if (replay.state === "same") return { success: true, order: replay.order };
        if (replay.state === "different") {
          return {
            success: false,
            error: "That request was already used for a different order. Please try again.",
          };
        }
      }
    }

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

    // Any unpaid bill at the table, however many (plan next-party 6.1): with two, a "single row" read errors, and an
    // ignored error read as "no bill". A table that has one is edited instead, unless the order is for a group of its own
    // ("A new group: new bill", D30, `new_bill`). The service checks again under the table's lock.
    if (data.new_bill !== true) {
      const { data: existingOrders, error: existingError } = await supabase
        .from("orders")
        .select("id")
        .eq("business_id", businessId)
        .eq("table_id", data.table_id)
        .eq("payment_status", "pending")
        .limit(1);
      if (existingError) throw existingError;
      if (existingOrders && existingOrders.length > 0) {
        return {
          success: false,
          error: "This table already has an active order. Use edit instead.",
        };
      }
    }

    const built = await buildOrderItems(supabase, businessId, data.items);
    if (!built.success || !built.lines)
      return { success: false, error: built.error };
    // The lines come back in the order of the request: each keeps the status it was asked for.
    const lines = built.lines.map((line, i) => ({ ...line, status: data.items[i].status ?? "pending" }));

    const rates = await getBusinessTaxRates(supabase, businessId);
    if (!rates.success) return { success: false, error: rates.error };

    // The order and its lines are written in one short transaction (lib/orders/service.ts).
    // Nothing slow happens inside it.
    const placed = await placeStaffOrder({
      businessId,
      userId: access.userId,
      tableId: data.table_id,
      lines,
      specialNote: data.special_note || null,
      gstRate: rates.gstRate,
      serviceChargeRate: rates.serviceChargeRate,
      clientRequestId,
      newBill: data.new_bill === true,
    });
    if (!placed.ok) return { success: false, error: placed.error };
    const order = placed.order;

    revalidatePath("/owner-dashboard/order");
    invalidateOrderTablesCache(businessId);
    invalidateAnalyticsCache(businessId);
    notifyAnalyticsUpdate(businessId);
    return { success: true, order: order as Order };
  } catch (error) {
    console.error("Error creating order:", error);
    return {
      success: false,
      error: await userError(error, "Failed to create order"),
    };
  }
}

// ---------------------------------------------------------------------------
// Create a takeaway (pickup or delivery): an order with no table
// ---------------------------------------------------------------------------

export async function createTakeaway(data: {
  items: Array<{ menu_item_id: string; size_id: string; quantity: number; note?: string | null }>;
  special_note?: string | null;
  client_request_id?: string;
  name: string;
  phone: string;
  handover: "pickup" | "delivery";
  location?: string | null;
  packaging_waived?: boolean;
  packaging?: Array<{ optionId: string; quantity: number }>;
}): Promise<{ success: boolean; order?: Order; error?: string }> {
  try {
    const access = await requirePermission("order:create");
    if (!access.ok) return { success: false, error: access.error };
    if (!takeawayEnabled()) return { success: false, error: TAKEAWAY_OFF };
    const businessId = access.businessId;

    const details = cleanTakeawayInput({
      name: data.name,
      phone: data.phone,
      handover: data.handover,
      location: data.location,
      waived: data.packaging_waived,
      packaging: data.packaging,
    });
    if (!details.ok) return { success: false, error: details.error };
    if (!Array.isArray(data.items) || data.items.length === 0) return { success: false, error: "Add at least one dish" };

    const clientRequestId = usableRequestId(data.client_request_id);
    const noteChecks = data.items.map((item) => cleanNote(item.note));
    if (!noteChecks.every((n) => n.ok)) return { success: false, error: "A dish note is too long" };
    const notes = noteChecks.map((n) => (n as { ok: true; note: string | null }).note);

    // A retry of a request that already succeeded gets the first order back (before any other check).
    if (data.client_request_id) {
      const replay = await lookupStaffReplay({
        businessId,
        userId: access.userId,
        tableId: null,
        lines: data.items.map((item, i) => ({
          menu_item_id: item.menu_item_id,
          size_id: item.size_id,
          quantity: item.quantity,
          note: notes[i],
          item_name: "",
          size_name: "",
          unit_price: 0,
        })),
        specialNote: data.special_note || null,
        clientRequestId,
        takeaway: details.value,
      });
      if (replay.state === "same") return { success: true, order: replay.order };
      if (replay.state === "different") {
        return { success: false, error: "That request was already used for a different order. Please try again." };
      }
    }

    const supabase = await createSupabaseServerClient();
    const built = await buildOrderItems(supabase, businessId, data.items);
    if (!built.success || !built.lines) return { success: false, error: built.error };
    const lines = built.lines.map((line) => ({ ...line, status: "pending" as const }));

    const rates = await getBusinessTaxRates(supabase, businessId);
    if (!rates.success) return { success: false, error: rates.error };

    const placed = await placeStaffOrder({
      businessId,
      userId: access.userId,
      tableId: null,
      lines,
      specialNote: data.special_note || null,
      gstRate: rates.gstRate,
      serviceChargeRate: rates.serviceChargeRate,
      clientRequestId,
      takeaway: details.value,
    });
    if (!placed.ok) return { success: false, error: placed.error };
    // Waiving the packaging is a discount: record who did it. (Placing a takeaway is otherwise routine and not an event.)
    if (details.value.waived) {
      recordAuditAfter(await auditContextFrom(access), {
        action: "order.packaging.waive",
        target: { type: "order", id: placed.order.id, label: details.value.name },
      });
    }

    revalidatePath("/owner-dashboard/order");
    invalidateOrderTablesCache(businessId);
    invalidateAnalyticsCache(businessId);
    notifyAnalyticsUpdate(businessId);
    return { success: true, order: placed.order as Order };
  } catch (error) {
    console.error("Error creating takeaway:", error);
    return { success: false, error: await userError(error, "Failed to create takeaway") };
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
    const access = await requirePermission("order:edit");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const startedItems = data.started_items ?? [];
    const startError = await checkStartStatuses(startedItems.map((item) => item.status));
    if (startError) return { success: false, error: startError };
    // Lines already marked to go may stay (and be changed) while the switch is off; a dish not yet to go on this order may not be marked.
    if (data.items?.some((item) => item.to_go) && !takeawayEnabled()) {
      if (marksNewToGo(data.items, await readOrderLines(businessId, orderId))) return { success: false, error: TAKEAWAY_OFF };
    }
    if (startedItems.some((item) => (item.status as string) === "pending" || !(item.quantity > 0))) {
      return { success: false, error: "Each dish added with a status needs a quantity and a status other than not started" };
    }

    const supabase = await createSupabaseServerClient();
    const { data: existingOrder, error: fetchError } = await supabase
      .from("orders")
      .select("id, payment_status")
      .eq("id", orderId)
      .eq("business_id", businessId)
      .single();

    if (fetchError || !existingOrder)
      return { success: false, error: "Order not found" };
    if (existingOrder.payment_status !== "pending") {
      return { success: false, error: "Cannot update a completed order" };
    }

    // Everything slow happens here, BEFORE the order is locked: the sold-out check, the current menu
    // prices and the restaurant's rates. The change itself (lib/orders/service.ts) then re-reads the
    // lines under the lock, so an edit never overwrites a status the kitchen set in the meantime.
    let requested: GroupedQuantity[] | undefined;
    let snapshots: Map<string, LineSnapshot> | undefined;
    let verifiedDemandKeys: Set<string> | undefined;
    let rates: { gstRate: number; serviceChargeRate: number } | undefined;
    let startedLines: NewLine[] | undefined;

    if (startedItems.length > 0) {
      // Dishes added with a status are on this menu too (and not sold out), with the menu's own name and price.
      const built = await buildOrderItems(supabase, businessId, startedItems);
      if (!built.success || !built.lines) return { success: false, error: built.error };
      startedLines = built.lines.map((line, i) => ({ ...line, status: startedItems[i].status }));
    }

    if (data.items || startedLines) {
      // Priced at the restaurant's current rates, as any edit of the lines is.
      const taxRates = await getBusinessTaxRates(supabase, businessId);
      if (!taxRates.success) return { success: false, error: taxRates.error };
      rates = { gstRate: taxRates.gstRate, serviceChargeRate: taxRates.serviceChargeRate };
    }

    if (data.items) {
      requested = groupInputQuantities(data.items);

      // New demand (a new line, or a higher quantity than the order already holds) must be an item
      // on this menu that is not sold out. Lines the order already holds can stay as they are, so an
      // item that sold out after it was ordered does not block editing the rest.
      const heldQty = new Map<string, number>();
      for (const line of await readOrderLines(businessId, orderId)) {
        const key = lineKey(line.menu_item_id, line.size_id, line.to_go);
        heldQty.set(key, (heldQty.get(key) ?? 0) + line.quantity);
      }
      const newDemand = requested.filter(
        (req) =>
          req.quantity > (heldQty.get(lineKey(req.menu_item_id, req.size_id, req.to_go)) ?? 0),
      );
      const orderable = await checkItemsOrderable(
        supabase,
        businessId,
        newDemand.map((req) => req.menu_item_id),
      );
      if (!orderable.ok) return { success: false, error: orderable.error };
      verifiedDemandKeys = new Set(
        newDemand.map((req) => lineKey(req.menu_item_id, req.size_id, req.to_go)),
      );

      // Current menu snapshots for the requested dishes, so new pending lines use up-to-date
      // display data and pricing.
      snapshots = new Map();
      const uniqueSizeIds = [...new Set(requested.map((i) => i.size_id))];
      const uniqueItemIds = [...new Set(requested.map((i) => i.menu_item_id))];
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
          snapshots.set(lineKey(menuItemId, sizeId), {
            menu_item_id: menuItemId,
            size_id: sizeId,
            item_name:
              ((row.menu_items as Record<string, unknown> | null)?.name as
                | string
                | undefined) ?? "Unknown",
            size_name: row.size_name as string,
            unit_price: Number(row.price),
          });
        }
      }

    }

    const edited = await editStaffOrder({
      businessId,
      userId: access.userId,
      orderId,
      requested,
      snapshots,
      verifiedDemandKeys,
      rates,
      specialNote: data.special_note,
      audit: await auditContextFrom(access),
      startedLines,
      startedRequestId: usableRequestId(data.client_request_id) ?? undefined,
    });
    if (!edited.ok) return { success: false, error: edited.error };
    const updatedOrder = edited.order;

    revalidatePath("/owner-dashboard/order");
    invalidateOrderTablesCache(businessId);
    invalidateAnalyticsCache(businessId);
    notifyAnalyticsUpdate(businessId);
    return { success: true, order: updatedOrder as Order };
  } catch (error) {
    console.error("Error updating order:", error);
    return {
      success: false,
      error: await userError(error, "Failed to update order"),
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

    // An allowlist, not "anyone but kitchen": an unknown or future role is refused too (order:edit).
    const access = await requirePermission("order:edit");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    // One transaction (it was a read, two checks and an update through the pgrest client): the order is locked, so the bill that is
    // checked is the bill that moves, and the move commits together with its record. It moves a bill between tables.
    const audit = await auditContextFrom(access);
    const moved = await withTransaction(
      async (client): Promise<{ ok: true; order: Order } | { ok: false; error: string }> => {
        const { rows: found } = await client.query<Order & { table_id: string | null }>(
          `SELECT * FROM public.orders WHERE id = $1 AND business_id = $2 FOR UPDATE`,
          [orderId, businessId],
        );
        const existingOrder = found[0];
        if (!existingOrder) return { ok: false, error: "Order not found" };
        if (existingOrder.payment_status !== "pending") return { ok: false, error: "Only active orders can be moved" };
        // A takeaway has no table to move from, and moving it to one would make it a table's bill.
        if ((existingOrder as { kind?: string }).kind === "takeaway") return { ok: false, error: "A takeaway cannot be moved to a table" };
        if (existingOrder.table_id === targetTableId) return { ok: false, error: "Order is already on that table" };

        const { rows: targets } = await client.query<{ is_active: boolean; table_number: string }>(
          `SELECT is_active, table_number FROM public.restaurant_tables WHERE id = $1 AND business_id = $2`,
          [targetTableId, businessId],
        );
        const targetTable = targets[0];
        if (!targetTable) return { ok: false, error: "Target table not found" };
        if (!targetTable.is_active) return { ok: false, error: "Target table is inactive" };

        // A bill may move to a table that already has bills (plan next-party 3.4): the bill's own group moves with it, and
        // nothing else at the target is touched. It is refused, in plain words, only when the bill's group is ORDERING by
        // phone and the target already has a group ordering (migration 044 allows one ordering group per table; the update
        // below would fail on that and is caught the same way).
        const groupOrdering = `Table ${targetTable.table_number} has a group ordering from their phones. Move this bill after one of the groups has finished.`;
        if (await billMoveBlocked(client, businessId, orderId, targetTableId)) return { ok: false, error: groupOrdering };

        const { rows: from } = existingOrder.table_id
          ? await client.query<{ table_number: string }>(`SELECT table_number FROM public.restaurant_tables WHERE id = $1`, [existingOrder.table_id])
          : { rows: [] as { table_number: string }[] };

        let updated: Order | undefined;
        try {
          // A savepoint, so a group ordering at the target at this very moment (the unique index of migration 044) can be
          // answered in plain words without aborting the transaction it is in.
          await client.query("SAVEPOINT move_bill");
          ({ rows: [updated] } = await client.query<Order>(
            `UPDATE public.orders SET table_id = $3, updated_at = now() WHERE id = $1 AND business_id = $2 AND payment_status = 'pending' RETURNING *`,
            [orderId, businessId, targetTableId],
          ));
          await client.query("RELEASE SAVEPOINT move_bill");
        } catch (error) {
          if ((error as { code?: string } | null)?.code === "23505") {
            await client.query("ROLLBACK TO SAVEPOINT move_bill");
            return { ok: false, error: groupOrdering };
          }
          throw error;
        }
        if (!updated) return { ok: false, error: "Order not found" };

        await recordAudit(client, audit, {
          action: "order.table.switch",
          target: { type: "order", id: orderId, label: `Table ${targetTable.table_number}` },
          changes: { table: { from: from[0] ? `Table ${from[0].table_number}` : null, to: `Table ${targetTable.table_number}` } },
        });
        return { ok: true, order: updated };
      },
    );
    if (!moved.ok) return { success: false, error: moved.error };
    const updatedOrder = moved.order;

    revalidatePath("/owner-dashboard/order");
    return { success: true, order: updatedOrder as Order };
  } catch (error) {
    console.error("Error switching order table:", error);
    return {
      success: false,
      error: await userError(error, "Failed to switch table"),
    };
  }
}

// ---------------------------------------------------------------------------
// (There used to be a completePayment action here and a POST route for it. It marked an order
// "completed" without recording any payment, checked no role, and nothing in the app called it,
// so it was removed. Payments are recorded only by recordPayment, which is owner-only.)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Update item status (pending → preparing → served)
// ---------------------------------------------------------------------------

export async function updateItemStatus(
  data: UpdateItemStatusDTO,
): Promise<{ success: boolean; order?: Order; error?: string }> {
  try {
    // Everyone on the floor changes line statuses; which status each role may set is decided by the order service.
    const access = await requirePermission("order:item-status");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;
    const userRole = access.role;
    if (
      userRole !== "restaurant-owner" &&
      userRole !== "restaurant-admin" &&
      userRole !== "waiter" &&
      userRole !== "kitchen" &&
      userRole !== "bar"
    ) {
      return { success: false, error: "Unable to resolve user role" };
    }

    // The line is found, checked against the role rules and changed in one short transaction that
    // locks the order (lib/orders/service.ts), so two people changing lines of one order cannot
    // overwrite each other.
    const changed = await setLineStatus({
      businessId,
      orderId: data.order_id,
      role: userRole,
      lineId: data.line_id,
      menuItemId: data.menu_item_id,
      sizeId: data.size_id,
      status: data.status,
    });
    if (!changed.ok) return { success: false, error: changed.error };
    const updatedOrder = changed.order;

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
        await userError(error, "Failed to update item status"),
    };
  }
}

// ---------------------------------------------------------------------------
// Internal: snapshot helper
// ---------------------------------------------------------------------------

// Adding a dish already preparing, ready or served skips the kitchen and changes the bill, so it has its own permission
// (owner and restaurant admin, never delegable). Nobody may send a status that does not exist.
const START_STATUSES = ["pending", "preparing", "ready", "served"];
async function checkStartStatuses(statuses: Array<string | undefined>): Promise<string | null> {
  for (const status of statuses) {
    if (status !== undefined && !START_STATUSES.includes(status)) return "Invalid dish status";
  }
  if (statuses.some((status) => status !== undefined && status !== "pending")) {
    const allowed = await requirePermission("order:add-with-status");
    if (!allowed.ok) return "You are not allowed to add a dish with a status";
  }
  return null;
}

async function buildOrderItems(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  businessId: string,
  items: Array<{
    menu_item_id: string;
    size_id: string;
    quantity: number;
    note?: string | null;
    to_go?: boolean;
  }>,
): Promise<{ success: boolean; lines?: NewLine[]; error?: string }> {
  // Every item must be on this business's own menu and not sold out; sizes are looked up by id
  // below. This is the authoritative check: the customer and staff screens only mirror it.
  const orderable = await checkItemsOrderable(
    supabase,
    businessId,
    items.map((i) => i.menu_item_id),
  );
  if (!orderable.ok) return { success: false, error: orderable.error };

  const result: NewLine[] = [];
  for (const item of items) {
    const note = cleanNote(item.note);
    if (!note.ok) return { success: false, error: note.error };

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

    result.push({
      menu_item_id: item.menu_item_id,
      size_id: item.size_id,
      item_name:
        ((sizeData.menu_items as Record<string, unknown>)?.name as string) ??
        "Unknown",
      size_name: sizeData.size_name,
      unit_price: Number(sizeData.price),
      quantity: item.quantity,
      note: note.note,
      ...(item.to_go === true ? { to_go: true } : {}),
    });
  }
  return { success: true, lines: result };
}
