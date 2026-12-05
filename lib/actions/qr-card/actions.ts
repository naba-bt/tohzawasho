// lib/actions/qr-card/actions.ts
"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requirePermission } from "@/lib/auth/roles";
import { auditContextFrom } from "@/lib/audit/context";
import { recordAuditAfter } from "@/lib/audit/record";
import {
  isDefaultStyle,
  sanitizeQrCardStyle,
  type QrCardStyle,
} from "@/lib/qr-card/style";

export interface QrCardEditorData {
  style: QrCardStyle;
  restaurantName: string;
  logoUrl?: string;
}

/** What the "Customize QR card" editor opens with: the saved look, the restaurant's name and its logo (qr-card:edit). */
export async function getQrCardEditorData(): Promise<{
  success: boolean;
  data?: QrCardEditorData;
  error?: string;
}> {
  try {
    const access = await requirePermission("qr-card:edit");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const supabase = await createSupabaseServerClient();
    const { data: business, error } = await supabase
      .from("business_information")
      .select("user_id, logo_url, qr_card_style")
      .eq("id", businessId)
      .single();
    if (error || !business) return { success: false, error: "Restaurant information not found" };

    const { data: profile } = await supabase
      .from("user_profiles")
      .select("business_name")
      .eq("id", business.user_id)
      .single();

    return {
      success: true,
      data: {
        style: sanitizeQrCardStyle(business.qr_card_style),
        restaurantName: profile?.business_name || "Restaurant",
        logoUrl: business.logo_url || undefined,
      },
    };
  } catch (error) {
    console.error("Error loading QR card style:", error);
    return { success: false, error: "Failed to load the QR card style" };
  }
}

/**
 * Save the card's look (qr-card:edit). Whatever arrives is checked field by field first, so the database
 * only ever holds valid colours and known options. Saving the standard look clears the value.
 */
export async function saveQrCardStyle(input: unknown): Promise<{
  success: boolean;
  style?: QrCardStyle;
  error?: string;
}> {
  try {
    const access = await requirePermission("qr-card:edit");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const style = sanitizeQrCardStyle(input);
    const supabase = await createSupabaseServerClient();
    const { data: current } = await supabase.from("business_information").select("qr_card_style").eq("id", businessId).single();
    const { error } = await supabase
      .from("business_information")
      .update({
        qr_card_style: isDefaultStyle(style) ? null : style,
        updated_at: new Date().toISOString(),
      })
      .eq("id", businessId);
    if (error) throw error;

    // Best effort, after the response (pgrest cannot join a transaction). Only that the look changed, not what it became.
    if (JSON.stringify(sanitizeQrCardStyle(current?.qr_card_style)) !== JSON.stringify(style)) {
      recordAuditAfter(await auditContextFrom(access), { action: "qr-card.style.update", changes: { changed: true } });
    }

    revalidatePath("/owner-dashboard/tables");
    return { success: true, style };
  } catch (error) {
    console.error("Error saving QR card style:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to save the QR card style",
    };
  }
}
