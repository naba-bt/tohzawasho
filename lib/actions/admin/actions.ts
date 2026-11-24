// lib/actions/admin/actions.ts
// Platform decisions only a super admin makes. Today: which restaurants get customer ordering (guests ordering from
// their phones). Owners cannot switch it themselves any more; they only pause it for a rush (see
// `setOrderingPaused` in lib/actions/settings/actions.ts).
"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { pool } from "@/lib/db";
import { SUPER_ADMIN_ONLY, requireRole } from "@/lib/auth/roles";
import { invalidateAvailability } from "@/lib/menu/availability";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Allows or removes customer ordering for one restaurant. Off: the menu becomes view-only for guests and the server
 * refuses every guest order. On: the restaurant's owner can use it and pause it for a rush. Either way an old pause
 * is cleared, so "On" means on and a later "On" never starts out paused. Super admin only.
 */
export async function setRestaurantCustomerOrdering(
  businessId: string,
  enabled: boolean,
): Promise<{ success: boolean; data?: { businessId: string; enabled: boolean }; error?: string }> {
  try {
    // A super admin has no business of their own, so none is required; the target comes from the request,
    // which is exactly why the role check is the only thing standing between an owner and this.
    const access = await requireRole(SUPER_ADMIN_ONLY, { needBusiness: false });
    if (!access.ok) return { success: false, error: access.error };
    if (typeof businessId !== "string" || !UUID.test(businessId) || typeof enabled !== "boolean") {
      return { success: false, error: "Choose a restaurant and on or off" };
    }

    const { rows } = await pool.query<{ enabled: boolean }>(
      `INSERT INTO public.business_settings (business_id, customer_ordering_enabled, ordering_paused)
       SELECT id, $2::boolean, false FROM public.business_information WHERE id = $1
       ON CONFLICT (business_id) DO UPDATE
         SET customer_ordering_enabled = $2::boolean, ordering_paused = false, updated_at = now()
       RETURNING customer_ordering_enabled AS enabled`,
      [businessId, enabled],
    );
    if (!rows[0]) return { success: false, error: "Restaurant not found" };

    // The cached customer menu and the live state open menus poll are both dropped, so guests see it in seconds.
    revalidateTag(`menu-${businessId}`, { expire: 0 });
    invalidateAvailability(businessId);
    revalidatePath("/super-admin-dashboard/restaurants");
    revalidatePath("/owner-dashboard/settings");
    revalidatePath("/owner-dashboard/order");
    return { success: true, data: { businessId, enabled: rows[0].enabled } };
  } catch (error) {
    console.error("Error changing customer ordering for a restaurant:", error);
    return { success: false, error: "Failed to save the customer ordering setting" };
  }
}
