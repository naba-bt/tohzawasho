// Best and low performing dishes for the owner's dashboard.
//
// Performance is quantity sold in the selected period, on completed (paid) orders only. Ties are broken by
// revenue and then by name, so the same data always gives the same lists.
//
//   best  the dishes sold most, highest first. A dish that sold nothing is never "best".
//   low   the dishes on the menu right now that sold least, lowest first, including dishes that sold nothing
//         (those are the lowest of all). Dishes that are switched off or in a hidden category are not on the
//         menu, so they are never listed as low. A dish already in the best list is left out, so a small menu
//         does not show the same dish in both lists.

import type { MenuItemAnalytics } from "@/lib/types/order";

export const DISH_RANKING_SIZE = 10;

/** A dish that is on the menu right now (available, in an active category). */
export type MenuDish = { menu_item_id: string; item_name: string };

function bySoldDesc(a: MenuItemAnalytics, b: MenuItemAnalytics) {
  return (
    b.total_quantity_sold - a.total_quantity_sold ||
    b.total_revenue - a.total_revenue ||
    a.item_name.localeCompare(b.item_name) ||
    a.menu_item_id.localeCompare(b.menu_item_id)
  );
}

function bySoldAsc(a: MenuItemAnalytics, b: MenuItemAnalytics) {
  return (
    a.total_quantity_sold - b.total_quantity_sold ||
    a.total_revenue - b.total_revenue ||
    a.item_name.localeCompare(b.item_name) ||
    a.menu_item_id.localeCompare(b.menu_item_id)
  );
}

export function rankDishes(
  sold: MenuItemAnalytics[],
  menu: MenuDish[],
  size: number = DISH_RANKING_SIZE,
): { best: MenuItemAnalytics[]; low: MenuItemAnalytics[] } {
  const best = sold
    .filter((d) => d.total_quantity_sold > 0)
    .sort(bySoldDesc)
    .slice(0, size);
  const inBest = new Set(best.map((d) => d.menu_item_id));

  const soldById = new Map(sold.map((d) => [d.menu_item_id, d]));
  const low = menu
    .filter((dish) => !inBest.has(dish.menu_item_id))
    .map(
      (dish): MenuItemAnalytics =>
        soldById.get(dish.menu_item_id) ?? {
          menu_item_id: dish.menu_item_id,
          item_name: dish.item_name,
          total_quantity_sold: 0,
          total_revenue: 0,
          order_count: 0,
          average_price: 0,
        },
    )
    .sort(bySoldAsc)
    .slice(0, size);

  return { best, low };
}
