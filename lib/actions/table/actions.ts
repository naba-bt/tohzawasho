// lib/actions/table/actions.ts - COMPLETE FILE WITH TEMPLATE SUPPORT
"use server";

import {
  createSupabaseServerClient,
  supabaseAdmin,
} from "@/lib/supabase/server";
import {
  CreateTableDTO,
  PublicMenuData,
  QRCodeGenerationResult,
  TableResponse,
  UpdateTableDTO,
} from "@/lib/types/table-management";
import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";
import { randomUUID } from "crypto";
import QRCode from "qrcode";
import { compareTableNumbers } from "@/lib/utils/table-sort";
import { requirePermission } from "@/lib/auth/roles";
import { query, withTransaction } from "@/lib/db";
import { auditContextFrom } from "@/lib/audit/context";
import { diffChanges, hasChanges } from "@/lib/audit/diff";
import { recordAudit, recordAuditAfter } from "@/lib/audit/record";
import { isKnownRestaurant, isMenuOpenToGuests } from "@/lib/menu/availability";
import { MENU_UNAVAILABLE, RESTAURANT_NOT_FOUND, TABLE_NOT_FOUND } from "@/lib/menu/not-found";
import { readGuestAccess } from "@/lib/plans/subscription";
import { isUuid } from "@/lib/utils/uuid";
import { sanitizeQrCardStyle, type QrCardStyle } from "@/lib/qr-card/style";
import { userError } from "@/lib/audit/user-error";

// The customer menu page for a table is cached. Switching a table off/on, renumbering
// or deleting it must show up on the QR link straight away, including a cached 404
// for a table that was switched off and is now back on (that entry is not tagged, so
// it can only be dropped by path).
function invalidateCustomerMenu(businessId: string, tableId: string) {
  revalidateTag(`table-${tableId}`, { expire: 0 });
  revalidatePath(`/menu/${businessId}/${tableId}`);
}

// The token URL has its own cached page and its own cached token lookup. Drop both whenever
// a table is edited, archived or given a new token.
function invalidateTableToken(token: string) {
  revalidateTag(`table-token-${token}`, { expire: 0 });
  revalidatePath(`/t/${token}`);
}

// New interface for template-enabled QR generation
export interface QRCodeTemplateResult {
  success: boolean;
  qrCodeDataUrl?: string;
  templateDataUrl?: string;
  menuUrl?: string;
  restaurantName?: string;
  logoUrl?: string;
  style?: QrCardStyle;
  gstRate?: number;
  serviceChargeRate?: number;
  error?: string;
}

// The QR encodes only the table's opaque public_token, never a database id, so renaming,
// re-importing or re-keying data cannot invalidate a printed QR.
function buildMenuUrl(publicToken: string): string {
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  return `${baseUrl}/t/${publicToken}`;
}

// Get all tables for the current restaurant
export async function getTables(): Promise<TableResponse> {
  try {
    const access = await requirePermission("table:manage");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const supabase = await createSupabaseServerClient();

    const { data: tables, error } = await supabase
      .from("restaurant_tables")
      .select("*")
      .eq("business_id", businessId)
      .is("archived_at", null)
      .order("table_number", { ascending: true });

    if (error) throw error;

    // table_number is text, so the database sorts it as 1, 10, 11, 2: re-sort naturally.
    const sorted = [...(tables || [])].sort((a, b) =>
      compareTableNumbers(a.table_number, b.table_number),
    );

    return { success: true, tables: sorted };
  } catch (error) {
    console.error("Error fetching tables:", error);
    return {
      success: false,
      error: await userError(error, "Failed to fetch tables"),
    };
  }
}

// Create a new table
export async function createTable(
  tableData: CreateTableDTO,
): Promise<TableResponse> {
  try {
    const access = await requirePermission("table:manage");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const supabase = await createSupabaseServerClient();

    const { data: existingTable } = await supabase
      .from("restaurant_tables")
      .select("id")
      .eq("business_id", businessId)
      .eq("table_number", tableData.table_number)
      .is("archived_at", null)
      .single();

    if (existingTable) {
      return { success: false, error: "Table number already exists" };
    }

    const { data: table, error } = await supabase
      .from("restaurant_tables")
      .insert({
        business_id: businessId,
        table_number: tableData.table_number,
        is_active: tableData.is_active ?? true,
      })
      .select()
      .single();

    if (error) throw error;

    // Best effort, after the response: this path goes through the pgrest client and cannot share a transaction (plan 5.2).
    recordAuditAfter(await auditContextFrom(access), {
      action: "table.create",
      target: { id: table.id, label: `Table ${table.table_number}` },
      changes: { name: { from: null, to: `Table ${table.table_number}` }, active: { from: null, to: table.is_active !== false } },
    });

    revalidatePath("/owner-dashboard/tables");
    return { success: true, table };
  } catch (error) {
    console.error("Error creating table:", error);
    return {
      success: false,
      error: await userError(error, "Failed to create table"),
    };
  }
}

// Update a table
export async function updateTable(
  tableId: string,
  updates: UpdateTableDTO,
): Promise<TableResponse> {
  try {
    const access = await requirePermission("table:manage");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const supabase = await createSupabaseServerClient();

    if (updates.table_number) {
      const { data: existingTable } = await supabase
        .from("restaurant_tables")
        .select("id")
        .eq("business_id", businessId)
        .eq("table_number", updates.table_number)
        .is("archived_at", null)
        .neq("id", tableId)
        .single();

      if (existingTable) {
        return { success: false, error: "Table number already exists" };
      }
    }

    const { data: before } = await supabase
      .from("restaurant_tables")
      .select("table_number, is_active")
      .eq("id", tableId)
      .eq("business_id", businessId)
      .maybeSingle();

    const { data: table, error } = await supabase
      .from("restaurant_tables")
      .update(updates)
      .eq("id", tableId)
      .eq("business_id", businessId)
      .select()
      .single();

    if (error) throw error;

    const changes = diffChanges(
      { name: before ? `Table ${before.table_number}` : null, active: before ? before.is_active !== false : null },
      { name: `Table ${table.table_number}`, active: table.is_active !== false },
      ["name", "active"],
    );
    if (before && hasChanges(changes)) {
      recordAuditAfter(await auditContextFrom(access), { action: "table.update", target: { id: tableId, label: `Table ${table.table_number}` }, changes });
    }

    revalidatePath("/owner-dashboard/tables");
    invalidateCustomerMenu(businessId, tableId);
    if (table?.public_token) invalidateTableToken(table.public_token);
    return { success: true, table };
  } catch (error) {
    console.error("Error updating table:", error);
    return {
      success: false,
      error: await userError(error, "Failed to update table"),
    };
  }
}

// "Delete" archives the table: orders, token and QR are kept and the same QR comes back if
// the table is ever reactivated. An archived table's QR stops opening the menu.
export async function deleteTable(tableId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const access = await requirePermission("table:manage");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const supabase = await createSupabaseServerClient();

    // The order page only lists active tables, so archiving a table that still has an
    // unpaid order would hide that order while guests may still be seated.
    const { data: openOrder, error: openOrderError } = await supabase
      .from("orders")
      .select("id")
      .eq("table_id", tableId)
      .eq("business_id", businessId)
      .eq("payment_status", "pending")
      .limit(1)
      .maybeSingle();

    if (openOrderError) throw openOrderError;
    if (openOrder) {
      return {
        success: false,
        error:
          "This table has an open order. Complete it (take payment) before deleting the table.",
      };
    }

    const { data: table, error } = await supabase
      .from("restaurant_tables")
      .update({ archived_at: new Date().toISOString(), is_active: false })
      .eq("id", tableId)
      .eq("business_id", businessId)
      .select("public_token, table_number")
      .maybeSingle();

    if (error) throw error;
    if (!table) return { success: false, error: "Table not found" };

    recordAuditAfter(await auditContextFrom(access), { action: "table.delete", target: { id: tableId, label: `Table ${table.table_number}` } });

    revalidateTag(`order-tables-${businessId}`, { expire: 0 });
    revalidatePath("/owner-dashboard/tables");
    invalidateCustomerMenu(businessId, tableId);
    invalidateTableToken(table.public_token);
    return { success: true };
  } catch (error) {
    console.error("Error archiving table:", error);
    return {
      success: false,
      error: await userError(error, "Failed to delete table"),
    };
  }
}

// Issue a new token for a table (lost or abused sticker). The old QR stops working: both the
// old /t/<token> URL and the legacy /menu/<businessId>/<tableId> URL printed before tokens.
export async function replaceTableQR(tableId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const access = await requirePermission("table:manage");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    // One transaction (it was two pgrest requests): the token is replaced, and the record of it commits with it. The old printed QR
    // stops working the moment this commits, which is why it is worth its own event.
    const audit = await auditContextFrom(access);
    const replaced = await withTransaction(async (client) => {
      const { rows } = await client.query<{ public_token: string; table_number: string }>(
        `SELECT public_token, table_number FROM public.restaurant_tables WHERE id = $1 AND business_id = $2 FOR UPDATE`,
        [tableId, businessId],
      );
      if (!rows[0]) return null;
      const next = randomUUID().replace(/-/g, "").slice(0, 12);
      await client.query(
        `UPDATE public.restaurant_tables SET public_token = $3, legacy_redirect = false, updated_at = now() WHERE id = $1 AND business_id = $2`,
        [tableId, businessId, next],
      );
      await recordAudit(client, audit, {
        action: "table.qr.replace",
        target: { type: "table", id: tableId, label: `Table ${rows[0].table_number}` },
      });
      return { oldToken: rows[0].public_token, newToken: next };
    });
    if (!replaced) return { success: false, error: "Table not found" };
    const current = { public_token: replaced.oldToken };
    const table = { public_token: replaced.newToken };

    revalidatePath("/owner-dashboard/tables");
    invalidateCustomerMenu(businessId, tableId);
    invalidateTableToken(current.public_token);
    invalidateTableToken(table.public_token);
    return { success: true };
  } catch (error) {
    console.error("Error replacing table QR:", error);
    return {
      success: false,
      error: await userError(error, "Failed to replace QR"),
    };
  }
}

// Generate QR code for a table - ORIGINAL VERSION (kept for backward compatibility)
export async function generateTableQRCode(
  tableId: string,
): Promise<QRCodeGenerationResult> {
  try {
    const access = await requirePermission("table:manage");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const supabase = await createSupabaseServerClient();

    const { data: table, error: tableError } = await supabase
      .from("restaurant_tables")
      .select("*")
      .eq("id", tableId)
      .eq("business_id", businessId)
      .single();

    if (tableError || !table) {
      return { success: false, error: "Table not found" };
    }

    const menuUrl = buildMenuUrl(table.public_token);

    // Generate QR code
    const qrCodeDataUrl = await QRCode.toDataURL(menuUrl, {
      width: 400,
      margin: 2,
      color: {
        dark: "#000000",
        light: "#FFFFFF",
      },
      errorCorrectionLevel: "M",
    });


    return {
      success: true,
      qrCodeDataUrl,
      menuUrl,
    };
  } catch (error) {
    console.error("Error generating QR code:", error);
    return {
      success: false,
      error:
        await userError(error, "Failed to generate QR code"),
    };
  }
}

// NEW: Generate QR code with restaurant template data
export async function generateTableQRCodeWithTemplate(
  tableId: string,
): Promise<QRCodeTemplateResult> {
  try {
    const access = await requirePermission("table:manage");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const supabase = await createSupabaseServerClient();

    // Get table information
    const { data: table, error: tableError } = await supabase
      .from("restaurant_tables")
      .select("*")
      .eq("id", tableId)
      .eq("business_id", businessId)
      .single();

    if (tableError || !table) {
      return { success: false, error: "Table not found" };
    }

    // Get restaurant information and business name by following the reference chain
    const { data: businessData, error: businessError } = await supabase
      .from("business_information")
      .select("user_id, logo_url, gst_rate, service_charge_rate, qr_card_style")
      .eq("id", businessId)
      .single();

    if (businessError || !businessData) {
      console.error("Business error:", businessError);
      return { success: false, error: "Restaurant information not found" };
    }

    // Get business name from user_profiles using user_id
    const { data: userData, error: userError } = await supabase
      .from("user_profiles")
      .select("business_name")
      .eq("id", businessData.user_id)
      .single();

    if (userError || !userData) {
      console.error("User profile error:", userError);
      return { success: false, error: "Restaurant information not found" };
    }

    const menuUrl = buildMenuUrl(table.public_token);

    // Generate QR code with high error correction to support logo overlay
    const qrCodeDataUrl = await QRCode.toDataURL(menuUrl, {
      width: 800,
      margin: 2,
      color: {
        dark: "#000000",
        light: "#FFFFFF",
      },
      errorCorrectionLevel: "H",
    });


    return {
      success: true,
      qrCodeDataUrl,
      menuUrl,
      restaurantName: userData.business_name || "Restaurant",
      logoUrl: businessData.logo_url || undefined,
      style: sanitizeQrCardStyle(businessData.qr_card_style),
      gstRate: businessData.gst_rate ?? 0,
      serviceChargeRate: businessData.service_charge_rate ?? 0,
    };
  } catch (error) {
    console.error("Error generating QR code with template:", error);
    return {
      success: false,
      error:
        await userError(error, "Failed to generate QR code"),
    };
  }
}

// PUBLIC: resolve a scanned token to its table, or null when there is none. Cached under table-token-<token>, which
// Replace QR, archiving and table edits revalidate, so the change shows up immediately. Throws when the database
// cannot answer.
export async function resolveTableToken(
  token: string,
): Promise<{ businessId: string; tableId: string } | null> {
  const lookup = unstable_cache(
    async () => {
      const { data, error } = await supabaseAdmin
        .from("restaurant_tables")
        .select("id, business_id")
        .eq("public_token", token)
        .eq("is_active", true)
        .is("archived_at", null)
        .maybeSingle();

      // Throw so a database error is never stored as "not found".
      if (error) throw error;
      return data ? { businessId: data.business_id, tableId: data.id } : null;
    },
    ["table-token", token],
    { tags: [`table-token-${token}`], revalidate: 900 },
  );

  // A database error is thrown, never turned into null: null means "there is no such table" (a 404 that a cached
  // page keeps, and a guest told the table is gone). The caller says what an unreadable lookup means for it.
  return lookup();
}

// PUBLIC: old QRs printed as /menu/<businessId>/<tableId> keep working until the table's QR is
// replaced (legacy_redirect = false), so a replaced QR is revoked in the old format too.
export async function getTableTokenByIds(
  businessId: string,
  tableId: string,
): Promise<string | null> {
  const { data } = await supabaseAdmin
    .from("restaurant_tables")
    .select("public_token")
    .eq("id", tableId)
    .eq("business_id", businessId)
    .eq("is_active", true)
    .eq("legacy_redirect", true)
    .is("archived_at", null)
    .maybeSingle();

  return data?.public_token ?? null;
}

export async function getPublicMenuDataByToken(
  token: string,
): Promise<{ success: boolean; data?: PublicMenuData; error?: string }> {
  let ids: { businessId: string; tableId: string } | null;
  try {
    ids = await resolveTableToken(token);
  } catch (error) {
    // Not "table not found": the page throws this, so a table that exists never gets a cached 404 (review of #170).
    console.error("Error resolving table token:", error);
    return { success: false, error: "The menu could not be loaded" };
  }
  if (!ids) return { success: false, error: TABLE_NOT_FOUND };
  return getPublicMenuData(ids.businessId, ids.tableId);
}

// "Popular" on the customer menu: the dishes ordered most over the last 30 days, a few for
// food and a few for drinks so both tabs get some. An order line counts once whatever its
// quantity (one big table order shouldn't crown a dish), and a dish needs a few orders before
// it can be called popular at all.
const POPULAR_WINDOW_DAYS = 30;
const POPULAR_PER_KIND = 3;
const POPULAR_MIN_ORDERS = 3;

// The database counts (a handful of rows back, not every order line), and the counts are cached
// per restaurant for an hour: they barely move, and the per-table menu cache, which is dropped on
// every menu edit, then never has to count again.
async function countRecentOrders(businessId: string): Promise<Array<[string, number]>> {
  const rows = await query<{ menu_item_id: string; n: number }>(
    `SELECT menu_item_id, count(*)::int AS n
       FROM public.order_items
      WHERE business_id = $1
        AND status IN ('pending', 'preparing', 'ready', 'served')
        AND placed_at >= now() - make_interval(days => $2)
      GROUP BY menu_item_id
     HAVING count(*) >= $3`,
    [businessId, POPULAR_WINDOW_DAYS, POPULAR_MIN_ORDERS],
  );
  return rows.map((r) => [r.menu_item_id, r.n]);
}

async function getPopularItemIds(
  businessId: string,
  categories: Array<{ id: string; kind?: string | null }>,
  items: Array<{ id: string; category_id: string }>,
): Promise<Set<string>> {
  // A nice-to-have: whatever goes wrong here, the menu still loads, just without the tags.
  let counted: Array<[string, number]> = [];
  try {
    counted = await unstable_cache(
      () => countRecentOrders(businessId),
      [`popular-dishes-v1-${businessId}`],
      { revalidate: 3600 },
    )();
  } catch (error) {
    console.error("Popular dishes fetch error:", error);
    return new Set();
  }
  const counts = new Map(counted);

  const kindOfCategory = new Map(
    categories.map((c) => [c.id, c.kind === "drink" ? "drink" : "food"]),
  );
  const ranked = { food: [] as Array<[string, number]>, drink: [] as Array<[string, number]> };
  for (const item of items) {
    const n = counts.get(item.id) ?? 0;
    if (n < POPULAR_MIN_ORDERS) continue;
    ranked[kindOfCategory.get(item.category_id) === "drink" ? "drink" : "food"].push([item.id, n]);
  }

  const popular = new Set<string>();
  for (const list of [ranked.food, ranked.drink]) {
    list
      .sort((a, b) => b[1] - a[1])
      .slice(0, POPULAR_PER_KIND)
      .forEach(([id]) => popular.add(id));
  }
  return popular;
}

// The restaurant's menu as guests see it, without a table: what the table's page and the restaurant's own menu page
// (shown after a visit ended, plan next-party 3.8) are both built from. Throws when the restaurant is not found.
async function buildRestaurantMenu(businessId: string): Promise<Omit<PublicMenuData, "table">> {
  try {
    // Use admin client so RLS doesn't filter rows for unauthenticated visitors
    const supabase = supabaseAdmin;

    // Get restaurant info
    const { data: businessData, error: businessError } = await supabase
      .from("business_information")
      .select(
        `
        id,
        user_id,
        business_type,
        location,
        description,
        logo_url,
        cover_photo_url,
        gst_rate,
        service_charge_rate
      `,
      )
      .eq("id", businessId)
      .maybeSingle();

    // Failures throw instead of returning, so unstable_cache never stores them
    // (a QR scanned before a table exists must not get a cached "not found"). A database error is thrown as itself,
    // never as "Restaurant not found": only that one becomes a 404 page (lib/menu/not-found.ts).
    if (businessError) throw businessError;
    if (!businessData) throw new Error(RESTAURANT_NOT_FOUND);

    // Get business name from user_profiles using the user_id
    const { data: userProfileData, error: profileError } = await supabase
      .from("user_profiles")
      .select("business_name")
      .eq("id", businessData.user_id)
      .single();

    if (profileError || !userProfileData) {
      console.error("User profile fetch error:", profileError);
    }

    const businessName = userProfileData?.business_name || "Restaurant";

    // Get categories with proper ordering (no nested ordering)
    const { data: categories, error: menuError } = await supabase
      .from("menu_categories")
      .select(
        `
        id,
        name,
        description,
        kind,
        display_order
      `,
      )
      .eq("business_id", businessId)
      .eq("is_active", true)
      .order("display_order", { ascending: true });

    if (menuError) throw menuError;

    // Get menu items separately with proper ordering
    const { data: menuItems, error: itemsError } = await supabase
      .from("menu_items")
      .select(
        `
        id,
        category_id,
        name,
        description,
        image_url,
        is_available,
        is_vegetarian,
        display_order
      `,
      )
      .in(
        "category_id",
        (categories || []).map((cat) => cat.id),
      )
      .eq("is_hidden", false) // a hidden dish is not on the guest menu
      .order("display_order", { ascending: true });

    if (itemsError) throw itemsError;

    // Get item sizes separately with proper ordering
    const { data: itemSizes, error: sizesError } = await supabase
      .from("menu_item_sizes")
      .select(
        `
        id,
        item_id,
        size_name,
        price,
        display_order
      `,
      )
      .in(
        "item_id",
        (menuItems || []).map((item) => item.id),
      )
      .order("display_order", { ascending: true });

    if (sizesError) throw sizesError;

    const popularIds = await getPopularItemIds(businessId, categories || [], menuItems || []);

    // Whether the platform has switched ordering from phones on for this restaurant (off by default;
    // only a super admin changes it). When off, the menu is view-only for guests.
    const { data: settingsRows } = await supabase
      .from("business_settings")
      .select("customer_ordering_enabled")
      .eq("business_id", businessId);
    const orderingEnabled =
      (settingsRows as Array<{ customer_ordering_enabled?: boolean }> | null)?.[0]?.customer_ordering_enabled === true &&
      (await readGuestAccess(businessId)).ordering; // and never on a plan without it

    // Organize data into the expected structure
    const organizedCategories = (categories || []).map((category) => ({
      id: category.id,
      name: category.name,
      description: category.description,
      kind: category.kind === "drink" ? ("drink" as const) : ("food" as const),
      items: (menuItems || [])
        .filter((item) => item.category_id === category.id)
        .map((item) => ({
          id: item.id,
          name: item.name,
          description: item.description,
          image_url: item.image_url,
          is_available: item.is_available,
          is_vegetarian: item.is_vegetarian,
          is_popular: popularIds.has(item.id),
          sizes: (itemSizes || [])
            .filter((size) => size.item_id === item.id)
            .map((size) => ({
              id: size.id,
              size_name: size.size_name,
              price: size.price,
            })),
        })),
    }));

    const publicMenuData: Omit<PublicMenuData, "table"> = {
      restaurant: {
        id: businessData.id,
        business_name: businessName,
        business_type: businessData.business_type,
        location: businessData.location,
        description: businessData.description,
        logo_url: businessData.logo_url,
        cover_photo_url: businessData.cover_photo_url,
        // Shown on the customer's order summary; the bill uses the same rates.
        gst_rate: Number(businessData.gst_rate ?? 0),
        service_charge_rate: Number(businessData.service_charge_rate ?? 0),
        ordering_enabled: orderingEnabled,
      },
      menu: {
        categories: organizedCategories,
      },
    };

    return publicMenuData;
  } catch (error) {
    console.error("Error fetching public menu data:", error);
    throw error;
  }
}

// PUBLIC: Get menu data for customers scanning QR codes - FIXED ORDERING
export async function getPublicMenuData(
  businessId: string,
  tableId: string,
): Promise<{ success: boolean; data?: PublicMenuData; error?: string }> {
  const getCachedData = unstable_cache(
    async (): Promise<PublicMenuData> => {
      const supabase = supabaseAdmin;
      // The table first, so a QR of a switched-off or deleted table fails without loading the whole menu.
      const { data: tableData, error: tableError } = await supabase
        .from("restaurant_tables")
        .select("id, table_number")
        .eq("id", tableId)
        .eq("business_id", businessId)
        .eq("is_active", true)
        .maybeSingle();

      // A database error is itself, never "not found" (a 404 page would be kept for 15 minutes).
      if (tableError) throw tableError;
      if (!tableData) {
        // No table here: say which is missing. An unknown restaurant is still "Restaurant not found".
        const { data: restaurant, error: restaurantError } = await supabase
          .from("business_information")
          .select("id")
          .eq("id", businessId)
          .maybeSingle();
        if (restaurantError) throw restaurantError;
        throw new Error(restaurant ? TABLE_NOT_FOUND : RESTAURANT_NOT_FOUND);
      }

      const menu = await buildRestaurantMenu(businessId);
      return { ...menu, table: { id: tableData.id, table_number: tableData.table_number } };
    },
    // v2: the cached value is now the menu itself, not a { success, data } wrapper.
    // v3: carries the GST and service charge rates for the order summary.
    // v4: carries whether guests can send orders (their list is "Your picks" when not).
    [`public-menu-v4-${businessId}-${tableId}`],
    {
      revalidate: 900, // 15 minutes
      tags: [`menu-${businessId}`, `table-${tableId}`],
    }
  );

  try {
    if (!(await isMenuOpenToGuests(businessId))) return { success: false, error: MENU_UNAVAILABLE };
    return { success: true, data: await getCachedData() };
  } catch (error) {
    return {
      success: false,
      error:
        await userError(error, "Failed to fetch menu data"),
    };
  }
}

// PUBLIC: the restaurant's menu without a table, view only (plan next-party 3.8): where a phone goes when its visit
// ended. The same menu as a table's page, cached the same way and dropped by every menu edit.
export async function getPublicRestaurantMenu(
  businessId: string,
): Promise<{ success: boolean; data?: Omit<PublicMenuData, "table">; error?: string }> {
  if (!isUuid(businessId)) return { success: false, error: RESTAURANT_NOT_FOUND };
  const getCachedData = unstable_cache(() => buildRestaurantMenu(businessId), [`public-restaurant-menu-v1-${businessId}`], {
    revalidate: 900, // 15 minutes, like a table's page
    tags: [`menu-${businessId}`],
  });
  try {
    // The same check as the sold-out endpoint (app/api/r): an id that is not a restaurant costs one small lookup and
    // never builds the menu. A database error throws and is answered below as an error, not as "not found".
    if (!(await isKnownRestaurant(businessId))) return { success: false, error: RESTAURANT_NOT_FOUND };
    if (!(await isMenuOpenToGuests(businessId))) return { success: false, error: MENU_UNAVAILABLE };
    return { success: true, data: await getCachedData() };
  } catch (error) {
    return { success: false, error: await userError(error, "Failed to fetch menu data") };
  }
}

/**
 * The guest menu exactly as a scan of this restaurant's QR shows it, for the preview on the owner's
 * Menu page (menu:view). It reads through the same cached loader as the QR page, which a menu edit
 * clears, so the preview is as fresh as what a guest would get. It borrows the restaurant's first
 * active table only to build the page; ordering is switched off, so nothing in the preview can start
 * an order.
 */
export async function getMenuPreviewData(): Promise<{
  success: boolean;
  data?: PublicMenuData;
  /** The restaurant has no active table yet, so there is no menu page to show. */
  noTable?: boolean;
  error?: string;
}> {
  try {
    const access = await requirePermission("menu:view");
    if (!access.ok) return { success: false, error: access.error };

    const supabase = await createSupabaseServerClient();
    const { data: tables, error } = await supabase
      .from("restaurant_tables")
      .select("id, table_number")
      .eq("business_id", access.businessId)
      .eq("is_active", true);
    if (error) throw error;
    const first = [...(tables ?? [])].sort((a, b) => compareTableNumbers(a.table_number, b.table_number))[0];
    if (!first) return { success: false, noTable: true };

    const result = await getPublicMenuData(access.businessId, first.id);
    if (!result.success || !result.data) return { success: false, error: result.error };
    return {
      success: true,
      data: { ...result.data, restaurant: { ...result.data.restaurant, ordering_enabled: false } },
    };
  } catch (error) {
    console.error("Error loading the menu preview:", error);
    return { success: false, error: "Failed to load the menu preview" };
  }
}
