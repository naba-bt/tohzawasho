// lib/actions/settings/actions.ts
"use server";

import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
import { pool, withTransaction } from "@/lib/db";
import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";
import { requirePermission } from "@/lib/auth/roles";
import { auditContextFrom } from "@/lib/audit/context";
import { diffChanges, hasChanges } from "@/lib/audit/diff";
import { recordAudit } from "@/lib/audit/record";
import { invalidateAvailability } from "@/lib/menu/availability";
import { parseMerchantNqr, type StaticNqrInfo } from "@/lib/utils/nqr";
import { userError } from "@/lib/audit/user-error";
import { normalizeGstNumber } from "@/lib/billing/gst-number";

export interface TaxSettings {
  gst_rate: number;
  service_charge_rate: number;
  /** The restaurant's GST registration number, printed on the bill; null when the owner has not entered one. */
  gst_number: string | null;
}

/** What the owner saves. Leaving `gst_number` out keeps the number as it is (callers that only change the rates). */
export type TaxSettingsUpdate = Pick<TaxSettings, "gst_rate" | "service_charge_rate"> & { gst_number?: string | null };


/** Fetch the restaurant-wide GST and service charge rates. */
export async function getTaxSettings(): Promise<{
  success: boolean;
  data?: TaxSettings;
  error?: string;
}> {
  try {
    // Every business role reads the rates and the payment QR (the bill needs them); the check comes before the cache.
    const access = await requirePermission("order:view");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const getCachedTaxSettings = unstable_cache(
      async () => {
        const supabase = supabaseAdmin;
        const { data, error } = await supabase
          .from("business_information")
          .select("gst_rate, service_charge_rate, gst_number")
          .eq("id", businessId)
          .single();

        if (error) throw error;

        return {
          success: true,
          data: {
            gst_rate: Number(data.gst_rate ?? 0),
            service_charge_rate: Number(data.service_charge_rate ?? 0),
            gst_number: (data.gst_number as string | null) ?? null,
          },
        };
      },
      [`tax-settings-${businessId}`],
      { revalidate: 300, tags: [`tax-settings-${businessId}`] },
    );

    return await getCachedTaxSettings();
  } catch (error) {
    console.error("Error fetching tax settings:", error);
    return {
      success: false,
      error:
        await userError(error, "Failed to fetch tax settings"),
    };
  }
}

/** Save restaurant-wide GST and service charge rates, and the GST number printed on the bill. */
export async function updateTaxSettings(settings: TaxSettingsUpdate): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    // Changing what every order is charged is the owner's decision alone.
    const access = await requirePermission("finance-settings:manage");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    if (settings.gst_rate < 0 || settings.gst_rate > 100) {
      return { success: false, error: "GST rate must be between 0 and 100" };
    }
    if (
      settings.service_charge_rate < 0 ||
      settings.service_charge_rate > 100
    ) {
      return {
        success: false,
        error: "Service charge rate must be between 0 and 100",
      };
    }

    // The GST number: left out keeps what is saved; blank clears it; anything else must look like a number.
    let gstNumber: { set: boolean; value: string | null } = { set: false, value: null };
    if (settings.gst_number !== undefined) {
      const parsed = normalizeGstNumber(settings.gst_number);
      if (!parsed.ok) return { success: false, error: parsed.error };
      gstNumber = { set: true, value: parsed.value };
    }

    // One transaction (it was a separate pgrest call, which cannot join one): the rates are read under a lock, changed, and the
    // record of the change commits with them. If the record cannot be written, the rates are not changed.
    const audit = await auditContextFrom(access);
    const found = await withTransaction(async (client) => {
      const { rows } = await client.query<{ gst_rate: number; service_charge_rate: number; gst_number: string | null }>(
        `SELECT gst_rate::float8 AS gst_rate, service_charge_rate::float8 AS service_charge_rate, gst_number
           FROM public.business_information WHERE id = $1 FOR UPDATE`,
        [businessId],
      );
      const before = rows[0];
      if (!before) return false;
      const nextGstNumber = gstNumber.set ? gstNumber.value : before.gst_number;
      await client.query(
        `UPDATE public.business_information SET gst_rate = $2, service_charge_rate = $3, gst_number = $4, updated_at = now() WHERE id = $1`,
        [businessId, settings.gst_rate, settings.service_charge_rate, nextGstNumber],
      );
      const changes = diffChanges(
        before,
        { gst_rate: settings.gst_rate, service_charge_rate: settings.service_charge_rate, gst_number: nextGstNumber },
        ["gst_rate", "service_charge_rate", "gst_number"],
      );
      if (hasChanges(changes)) await recordAudit(client, audit, { action: "settings.tax.update", changes });
      return true;
    });
    if (!found) return { success: false, error: "Restaurant not found" };

    revalidatePath("/owner-dashboard/profile");
    revalidatePath("/owner-dashboard/order");
    revalidatePath("/owner-dashboard/settings");
    revalidateTag(`tax-settings-${businessId}`, { expire: 0 });
    // The customer menu carries the rates for its order summary; drop it too so guests see the
    // new GST and service charge straight away.
    revalidateTag(`menu-${businessId}`, { expire: 0 });
    return { success: true };
  } catch (error) {
    console.error("Error updating tax settings:", error);
    return {
      success: false,
      error:
        await userError(error, "Failed to update tax settings"),
    };
  }
}

export interface PaymentQrSettings {
  payload: string;
  merchant: StaticNqrInfo;
}

/** The business's saved payment QR, or null when none is set. Staff can read it. */
export async function getPaymentQr(): Promise<{
  success: boolean;
  data?: PaymentQrSettings | null;
  error?: string;
}> {
  try {
    // Every business role reads the rates and the payment QR (the bill needs them); the check comes before the cache.
    const access = await requirePermission("order:view");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase
      .from("business_information")
      .select("payment_qr_payload")
      .eq("id", businessId)
      .single();
    if (error) throw error;

    const payload: string | null = data?.payment_qr_payload ?? null;
    if (!payload) return { success: true, data: null };
    return { success: true, data: { payload, merchant: parseMerchantNqr(payload) } };
  } catch (error) {
    console.error("Error fetching payment QR:", error);
    return { success: false, error: "Failed to fetch payment QR" };
  }
}

/** Save (or clear, with null) the payment QR. Owner only (finance-settings:manage): it decides where money goes. */
export async function updatePaymentQr(payload: string | null): Promise<{
  success: boolean;
  data?: PaymentQrSettings | null;
  error?: string;
}> {
  try {
    const access = await requirePermission("finance-settings:manage");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    let saved: PaymentQrSettings | null = null;
    if (payload !== null) {
      const text = payload.trim();
      saved = { payload: text, merchant: parseMerchantNqr(text) };
    }

    // One transaction, as for the tax rates. The record says THAT the QR changed, never what it holds (it carries the
    // merchant's account details).
    const audit = await auditContextFrom(access);
    const found = await withTransaction(async (client) => {
      const { rows } = await client.query<{ payment_qr_payload: string | null }>(
        `SELECT payment_qr_payload FROM public.business_information WHERE id = $1 FOR UPDATE`,
        [businessId],
      );
      if (!rows[0]) return false;
      const next = saved?.payload ?? null;
      await client.query(`UPDATE public.business_information SET payment_qr_payload = $2, updated_at = now() WHERE id = $1`, [businessId, next]);
      if ((rows[0].payment_qr_payload ?? null) !== next) {
        await recordAudit(client, audit, { action: "settings.payment-qr.update", changes: { changed: true }, detail: {} });
      }
      return true;
    });
    if (!found) return { success: false, error: "Restaurant not found" };

    revalidatePath("/owner-dashboard/settings");
    revalidatePath("/owner-dashboard/order");
    return { success: true, data: saved };
  } catch (error) {
    console.error("Error updating payment QR:", error);
    return {
      success: false,
      error:
        await userError(error, "Failed to save payment QR"),
    };
  }
}

// ---------------------------------------------------------------------------
// Separate bar (plan 9.3): the switch and which categories the bar makes
// ---------------------------------------------------------------------------

export interface StationSettings {
  separate_bar: boolean;
  categories: Array<{ id: string; name: string; station: "kitchen" | "bar" }>;
}

/** The bar switch and every category with its station. settings:manage. */
export async function getStationSettings(): Promise<{
  success: boolean;
  data?: StationSettings;
  error?: string;
}> {
  try {
    const access = await requirePermission("settings:manage");
    if (!access.ok) return { success: false, error: access.error };

    const [settings, categories] = await Promise.all([
      pool.query<{ separate_bar: boolean }>(
        `SELECT separate_bar FROM public.business_settings WHERE business_id = $1`,
        [access.businessId],
      ),
      pool.query<{ id: string; name: string; station: "kitchen" | "bar" }>(
        `SELECT id, name, station FROM public.menu_categories
          WHERE business_id = $1 AND is_active IS NOT false
          ORDER BY display_order, name`,
        [access.businessId],
      ),
    ]);
    return {
      success: true,
      data: {
        // A missing row means "all defaults" (migration 015).
        separate_bar: settings.rows[0]?.separate_bar ?? false,
        categories: categories.rows,
      },
    };
  } catch (error) {
    console.error("Error fetching station settings:", error);
    return { success: false, error: "Failed to fetch the bar settings" };
  }
}

/**
 * Save the bar switch and the bar's categories in one step ("Separate bar: On, then which
 * categories does the bar make?", plan 9.3). Lines already in a queue keep the station they were
 * placed with (plan 12); only new orders follow the new setting. settings:manage.
 */
export async function updateStationSettings(settings: {
  separate_bar: boolean;
  bar_category_ids: string[];
}): Promise<{ success: boolean; error?: string }> {
  try {
    const access = await requirePermission("settings:manage");
    if (!access.ok) return { success: false, error: access.error };
    const audit = await auditContextFrom(access);
    await withTransaction(async (client) => {
      // What it was, read under the lock the upsert is about to take, so the record says from and to truthfully.
      const barNames = async () =>
        (await client.query<{ name: string }>(`SELECT name FROM public.menu_categories WHERE business_id = $1 AND station = 'bar' ORDER BY name`, [access.businessId])).rows.map((r) => r.name);
      const { rows: current } = await client.query<{ separate_bar: boolean }>(
        `SELECT separate_bar FROM public.business_settings WHERE business_id = $1 FOR UPDATE`,
        [access.businessId],
      );
      const barBefore = await barNames();
      await client.query(
        `INSERT INTO public.business_settings (business_id, separate_bar)
         VALUES ($1, $2)
         ON CONFLICT (business_id) DO UPDATE SET separate_bar = $2, updated_at = now()`,
        [access.businessId, settings.separate_bar],
      );
      await client.query(
        `UPDATE public.menu_categories
            SET station = CASE WHEN id = ANY($2::uuid[]) THEN 'bar' ELSE 'kitchen' END,
                updated_at = now()
          WHERE business_id = $1`,
        [access.businessId, settings.bar_category_ids],
      );
      const changes = diffChanges(
        { separate_bar: current[0]?.separate_bar ?? false, bar_categories: barBefore },
        { separate_bar: settings.separate_bar, bar_categories: await barNames() },
        ["separate_bar", "bar_categories"],
      );
      if (hasChanges(changes)) await recordAudit(client, audit, { action: "settings.stations.update", changes });
    });

    revalidatePath("/owner-dashboard/settings");
    revalidatePath("/owner-dashboard/order");
    revalidatePath("/owner-dashboard/menu-setup");
    return { success: true };
  } catch (error) {
    console.error("Error updating station settings:", error);
    return { success: false, error: "Failed to save the bar settings" };
  }
}

// ---------------------------------------------------------------------------
// Customer ordering (plan 7.11): whether the restaurant has the feature is the super admin's switch
// (`setRestaurantCustomerOrdering` in lib/actions/admin/actions.ts); the owner only pauses and resumes it
// ---------------------------------------------------------------------------

export type CustomerOrdering = { enabled: boolean; paused: boolean };

/** Whether the platform has switched ordering from guests' phones on for this restaurant, and whether the owner paused it. Owner only. */
export async function getCustomerOrdering(): Promise<{ success: boolean; data?: CustomerOrdering; error?: string }> {
  try {
    const access = await requirePermission("settings:manage");
    if (!access.ok) return { success: false, error: access.error };
    const { rows } = await pool.query<{ enabled: boolean; paused: boolean }>(
      `SELECT customer_ordering_enabled AS enabled, ordering_paused AS paused
         FROM public.business_settings WHERE business_id = $1`,
      [access.businessId],
    );
    // No settings row means every default: off.
    return { success: true, data: { enabled: rows[0]?.enabled === true, paused: rows[0]?.paused === true } };
  } catch (error) {
    console.error("Error reading customer ordering:", error);
    return { success: false, error: "Failed to load the customer ordering setting" };
  }
}

/**
 * The owner's one switch for customer ordering: pause it for a rush, or resume (plan 7.11). Paused: guests can look
 * at the menu, nothing new reaches the kitchen, and the owner can still answer, order and take payment. Open tables
 * keep their lists and can still pay and take back what they sent. Whether the restaurant HAS the feature at all is
 * the super admin's decision, so this refuses while it is not switched on for the restaurant. settings:manage.
 */
export async function setOrderingPaused(
  paused: boolean,
): Promise<{ success: boolean; data?: CustomerOrdering; error?: string }> {
  try {
    const access = await requirePermission("settings:manage");
    if (!access.ok) return { success: false, error: access.error };
    if (typeof paused !== "boolean") return { success: false, error: "Choose pause or resume" };
    // One transaction (it was one statement): the switch and the record of it commit together, and a pause that cannot be recorded
    // does not happen. A repeat of the state it is already in is not an event.
    const audit = await auditContextFrom(access);
    const rows = await withTransaction(async (client) => {
      const { rows: current } = await client.query<{ paused: boolean }>(
        `SELECT ordering_paused AS paused FROM public.business_settings WHERE business_id = $1 AND customer_ordering_enabled FOR UPDATE`,
        [access.businessId],
      );
      if (!current[0]) return [];
      const { rows: updated } = await client.query<{ enabled: boolean; paused: boolean }>(
        `UPDATE public.business_settings
            SET ordering_paused = $2, updated_at = now()
          WHERE business_id = $1 AND customer_ordering_enabled
         RETURNING customer_ordering_enabled AS enabled, ordering_paused AS paused`,
        [access.businessId, paused],
      );
      if (current[0].paused !== paused) await recordAudit(client, audit, { action: paused ? "settings.ordering.pause" : "settings.ordering.resume" });
      return updated;
    });
    if (!rows[0]) return { success: false, error: "Ordering from phones is not switched on for your restaurant" };
    // The cached customer menu carries the setting it was built with, and open menus read it through the
    // availability cache: both are dropped so guests see the change within seconds, not 15 minutes.
    revalidateTag(`menu-${access.businessId}`, { expire: 0 });
    invalidateAvailability(access.businessId);
    revalidatePath("/owner-dashboard/settings");
    revalidatePath("/owner-dashboard/order");
    return { success: true, data: { enabled: rows[0].enabled, paused: rows[0].paused } };
  } catch (error) {
    console.error("Error pausing customer ordering:", error);
    return { success: false, error: "Failed to save the customer ordering setting" };
  }
}
