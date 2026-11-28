// The dishes that are on a restaurant's menu right now, for the low performers list: a dish that sold nothing
// has no order line, so it can only be found here. Switched-off dishes, hidden dishes and dishes in a hidden category are not
// on the menu and are left out.

import { pool } from "@/lib/db";
import type { MenuDish } from "@/lib/analytics/dish-ranking";

export async function readMenuDishes(businessId: string): Promise<MenuDish[]> {
  const { rows } = await pool.query<MenuDish>(
    `SELECT mi.id AS menu_item_id, mi.name AS item_name
       FROM public.menu_items mi
       JOIN public.menu_categories mc ON mc.id = mi.category_id
      WHERE mc.business_id = $1
        AND mc.is_active IS NOT FALSE
        AND mi.is_available IS NOT FALSE
        AND NOT coalesce(mi.is_hidden, false)`,
    [businessId],
  );
  return rows;
}
