// lib/actions/settings/actions.ts
"use server";

import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
import { pool, withTransaction } from "@/lib/db";
import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";
import {
  getCurrentUserBusinessId,
  getOwnedBusinessId,
} from "@/lib/auth/business";
import { OWNER_ONLY, requireRole } from "@/lib/auth/roles";
import { invalidateAvailability } from "@/lib/menu/availability";
import { parseMerchantNqr, type StaticNqrInfo } from "@/lib/utils/nqr";

export interface TaxSettings {
  gst_rate: number;
  service_charge_rate: number;
}


/** Fetch the restaurant-wide GST and service charge rates. */
export async function getTaxSettings(): Promise<{
  success: boolean;
  data?: TaxSettings;
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const getCachedTaxSettings = unstable_cache(
      async () => {
        const supabase = supabaseAdmin;
        const { data, error } = await supabase
          .from("business_information")
          .select("gst_rate, service_charge_rate")
          .eq("id", businessId)
          .single();

        if (error) throw error;

        return {
          success: true,
          data: {
            gst_rate: Number(data.gst_rate ?? 0),
            service_charge_rate: Number(data.service_charge_rate ?? 0),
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
        error instanceof Error ? error.message : "Failed to fetch tax settings",
    };
  }
}

/** Save restaurant-wide GST and service charge rates. */
export async function updateTaxSettings(settings: TaxSettings): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    // Changing what every order is charged is the owner's decision alone.
    const access = await requireRole(OWNER_ONLY);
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

    const supabase = await createSupabaseServerClient();
    const { error } = await supabase
      .from("business_information")
      .update({
        gst_rate: settings.gst_rate,
        service_charge_rate: settings.service_charge_rate,
        updated_at: new Date().toISOString(),
      })
      .eq("id", businessId);

    if (error) throw error;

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
        error instanceof Error
          ? error.message
          : "Failed to update tax settings",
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
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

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

/** Save (or clear, with null) the payment QR. Owner only: it decides where money goes. */
export async function updatePaymentQr(payload: string | null): Promise<{
  success: boolean;
  data?: PaymentQrSettings | null;
  error?: string;
}> {
  try {
    const businessId = await getOwnedBusinessId();
    if (!businessId) {
      return { success: false, error: "Only the business owner can change this" };
    }

    let saved: PaymentQrSettings | null = null;
    if (payload !== null) {
      const text = payload.trim();
      saved = { payload: text, merchant: parseMerchantNqr(text) };
    }

    const supabase = await createSupabaseServerClient();
    const { error } = await supabase
      .from("business_information")
      .update({
        payment_qr_payload: saved?.payload ?? null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", businessId);
    if (error) throw error;

    revalidatePath("/owner-dashboard/settings");
    revalidatePath("/owner-dashboard/order");
    return { success: true, data: saved };
  } catch (error) {
    console.error("Error updating payment QR:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to save payment QR",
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

/** The bar switch and every category with its station. Owner only: it is a settings screen. */
export async function getStationSettings(): Promise<{
  success: boolean;
  data?: StationSettings;
  error?: string;
}> {
  try {
    const access = await requireRole(OWNER_ONLY);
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
 * placed with (plan 12); only new orders follow the new setting. Owner only.
 */
export async function updateStationSettings(settings: {
  separate_bar: boolean;
  bar_category_ids: string[];
}): Promise<{ success: boolean; error?: string }> {
  try {
    const access = await requireRole(OWNER_ONLY);
    if (!access.ok) return { success: false, error: access.error };
    await withTransaction(async (client) => {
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
// Batch window (plan 13.2): how long the stations collect orders into bulk groups before they announce a batch
// ---------------------------------------------------------------------------

const BATCH_WINDOWS = [0, 5, 10, 15] as const;
export type BatchWindow = (typeof BATCH_WINDOWS)[number];

/** Minutes the stations collect orders into one batch (bulk groups form inside it); 0 is off. Owner only: it is a settings screen. */
export async function getBatchWindow(): Promise<{ success: boolean; minutes?: number; error?: string }> {
  try {
    const access = await requireRole(OWNER_ONLY);
    if (!access.ok) return { success: false, error: access.error };
    const { rows } = await pool.query<{ batch_window_minutes: number }>(
      `SELECT batch_window_minutes FROM public.business_settings WHERE business_id = $1`,
      [access.businessId],
    );
    // A missing row means "all defaults": bulk grouping is off until an owner chooses a window (migration 024).
    return { success: true, minutes: rows[0]?.batch_window_minutes ?? 0 };
  } catch (error) {
    console.error("Error fetching the batch window:", error);
    return { success: false, error: "Failed to fetch the bulk orders setting" };
  }
}

/** Off, 5, 10 or 15 minutes. A batch already collecting orders keeps the time it opened with. Owner only. */
export async function updateBatchWindow(minutes: number): Promise<{ success: boolean; error?: string }> {
  try {
    const access = await requireRole(OWNER_ONLY);
    if (!access.ok) return { success: false, error: access.error };
    if (!(BATCH_WINDOWS as readonly number[]).includes(minutes)) {
      return { success: false, error: "Choose Off, 5, 10 or 15 minutes" };
    }
    await pool.query(
      `INSERT INTO public.business_settings (business_id, batch_window_minutes)
       VALUES ($1, $2)
       ON CONFLICT (business_id) DO UPDATE SET batch_window_minutes = $2, updated_at = now()`,
      [access.businessId, minutes],
    );
    revalidatePath("/owner-dashboard/settings");
    return { success: true };
  } catch (error) {
    console.error("Error updating the batch window:", error);
    return { success: false, error: "Failed to save the bulk orders setting" };
  }
}

// ---------------------------------------------------------------------------
// Customer ordering (plan 7.11): the owner's two switches
// ---------------------------------------------------------------------------

export type CustomerOrdering = { enabled: boolean; paused: boolean };

/** Whether guests can order from their phones, and whether it is paused. Owner only. */
export async function getCustomerOrdering(): Promise<{ success: boolean; data?: CustomerOrdering; error?: string }> {
  try {
    const access = await requireRole(OWNER_ONLY);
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
 * Turns customer ordering on or off for the restaurant, or pauses and resumes it (plan 7.11). Off: the whole
 * feature is invisible to guests. Paused: guests can look at the menu, nothing new reaches the kitchen, and the
 * owner can still answer, order and take payment. Open tables keep their lists and can still pay and take back
 * what they sent. Turning it on also clears an old pause, so "On" means on. Owner only.
 */
export async function setCustomerOrdering(change: {
  enabled?: boolean;
  paused?: boolean;
}): Promise<{ success: boolean; data?: CustomerOrdering; error?: string }> {
  try {
    const access = await requireRole(OWNER_ONLY);
    if (!access.ok) return { success: false, error: access.error };
    if (
      (change.enabled !== undefined && typeof change.enabled !== "boolean") ||
      (change.paused !== undefined && typeof change.paused !== "boolean") ||
      (change.enabled === undefined && change.paused === undefined)
    ) {
      return { success: false, error: "Choose on, off, pause or resume" };
    }
    const paused = change.paused ?? (change.enabled === true ? false : undefined);
    const { rows } = await pool.query<{ enabled: boolean; paused: boolean }>(
      `INSERT INTO public.business_settings (business_id, customer_ordering_enabled, ordering_paused)
       VALUES ($1, coalesce($2::boolean, false), coalesce($3::boolean, false))
       ON CONFLICT (business_id) DO UPDATE
         SET customer_ordering_enabled = coalesce($2::boolean, public.business_settings.customer_ordering_enabled),
             ordering_paused = coalesce($3::boolean, public.business_settings.ordering_paused),
             updated_at = now()
       RETURNING customer_ordering_enabled AS enabled, ordering_paused AS paused`,
      [access.businessId, change.enabled ?? null, paused ?? null],
    );
    // The cached customer menu carries the setting it was built with, and open menus read it through the
    // availability cache: both are dropped so guests see the change within seconds, not 15 minutes.
    revalidateTag(`menu-${access.businessId}`, { expire: 0 });
    invalidateAvailability(access.businessId);
    revalidatePath("/owner-dashboard/settings");
    revalidatePath("/owner-dashboard/order");
    return { success: true, data: { enabled: rows[0].enabled, paused: rows[0].paused } };
  } catch (error) {
    console.error("Error updating customer ordering:", error);
    return { success: false, error: "Failed to save the customer ordering setting" };
  }
}
