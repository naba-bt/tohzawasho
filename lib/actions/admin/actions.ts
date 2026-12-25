// lib/actions/admin/actions.ts
// Platform decisions only a super admin makes. Today: which restaurants get customer ordering (guests ordering from
// their phones). Owners cannot switch it themselves any more; they only pause it for a rush (see
// `setOrderingPaused` in lib/actions/settings/actions.ts).
"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { withTransaction } from "@/lib/db";
import { requirePermission } from "@/lib/auth/roles";
import { auditContextFrom } from "@/lib/audit/context";
import { diffChanges, hasChanges } from "@/lib/audit/diff";
import { recordAudit } from "@/lib/audit/record";
import { invalidateAvailability } from "@/lib/menu/availability";
import { readGuestAccess } from "@/lib/plans/subscription";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Allows or removes customer ordering for one restaurant. Off: the menu becomes view-only for guests and the server
 * refuses every guest order. On: the restaurant's owner can use it and pause it for a rush. Either way an old pause
 * is cleared, so "On" means on and a later "On" never starts out paused. Platform staff only (restaurant:features.manage).
 */
export async function setRestaurantCustomerOrdering(
  businessId: string,
  enabled: boolean,
): Promise<{ success: boolean; data?: { businessId: string; enabled: boolean }; error?: string }> {
  try {
    // Platform roles have no business of their own; the target comes from the request, which is exactly why
    // the permission check is the only thing standing between an owner and this.
    const access = await requirePermission("restaurant:features.manage");
    if (!access.ok) return { success: false, error: access.error };
    if (typeof businessId !== "string" || !UUID.test(businessId) || typeof enabled !== "boolean") {
      return { success: false, error: "Choose a restaurant and on or off" };
    }

    // One transaction: the setting, and the record of the platform's decision, commit together or not at all.
    const audit = await auditContextFrom(access);
    const saved = await withTransaction(async (client) => {
      const { rows: named } = await client.query<{ name: string | null; enabled: boolean | null }>(
        `SELECT p.business_name AS name, s.customer_ordering_enabled AS enabled
           FROM public.business_information b
           JOIN public.user_profiles p ON p.id = b.user_id
           LEFT JOIN public.business_settings s ON s.business_id = b.id
          WHERE b.id = $1
            FOR UPDATE OF b`,
        [businessId],
      );
      if (!named[0]) return null;
      // It can always be switched off; on only where the restaurant's plan has it.
      if (enabled && !(await readGuestAccess(businessId, client)).ordering) return "not_in_plan" as const;
      const { rows } = await client.query<{ enabled: boolean }>(
        `INSERT INTO public.business_settings (business_id, customer_ordering_enabled, ordering_paused)
         VALUES ($1, $2::boolean, false)
         ON CONFLICT (business_id) DO UPDATE
           SET customer_ordering_enabled = $2::boolean, ordering_paused = false, updated_at = now()
         RETURNING customer_ordering_enabled AS enabled`,
        [businessId, enabled],
      );
      // No settings row meant "off". Switching on, or off again, with no change records nothing.
      const changes = diffChanges({ customer_ordering: named[0].enabled === true }, { customer_ordering: enabled }, ["customer_ordering"]);
      if (hasChanges(changes)) {
        await recordAudit(client, audit, {
          action: "restaurant.features.update",
          businessId,
          target: { type: "restaurant", id: businessId, label: named[0].name },
          changes,
        });
      }
      return rows[0];
    });
    if (!saved) return { success: false, error: "Restaurant not found" };
    if (saved === "not_in_plan") return { success: false, error: "Ordering from phones is part of Premium, and this restaurant is not on it" };
    const rows = [saved];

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
