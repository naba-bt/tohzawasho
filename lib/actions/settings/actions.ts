// lib/actions/settings/actions.ts
"use server";

import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";
import {
  getCurrentUserBusinessId,
  getOwnedBusinessId,
} from "@/lib/auth/business";
import { OWNER_ONLY, requireRole } from "@/lib/auth/roles";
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
