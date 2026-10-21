// lib/actions/settings/actions.ts
"use server";

import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";

export interface TaxSettings {
  gst_rate: number;
  service_charge_rate: number;
}

async function getCurrentUserBusinessId(): Promise<string | null> {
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

  // Fallback: staff member — look up employer's business
  const { data: profile } = await supabase
    .from("user_profiles")
    .select("employer_business_id")
    .eq("id", user.id)
    .single();
  return profile?.employer_business_id || null;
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
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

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
