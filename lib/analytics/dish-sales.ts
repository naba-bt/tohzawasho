// What each dish sold in the period, for All, Food and Drinks at once, from the lines of the paid orders.
//
// A line carries the kind (food or drink) its dish's category had when the line was placed (`kind_at_order`).
// Lines placed before that was recorded have none: they count under All only, never under Food or Drinks, and
// nothing guesses a kind for them from today's menu.
//
//   all    every line
//   food   lines recorded as food
//   drink  lines recorded as a drink
//
// A dish sold under both kinds (it was moved to another category) adds up in All, and each kind counts only its
// own lines. A dish keeps ONE name and id across the three lists: the name on its latest line.

import type { MenuItemAnalytics, OrderItemDetail } from "@/lib/types/order";

export type DishKind = "food" | "drink";

export const DISH_KINDS: readonly DishKind[] = ["food", "drink"];

export type SalesByKind = Record<"all" | DishKind, MenuItemAnalytics[]>;

type Totals = { quantity: number; revenue: number; lines: number };

function add(map: Map<string, Totals>, id: string, line: OrderItemDetail) {
  const totals = map.get(id) ?? { quantity: 0, revenue: 0, lines: 0 };
  totals.quantity += line.quantity;
  totals.revenue += line.subtotal;
  totals.lines += 1;
  map.set(id, totals);
}

function toDishes(map: Map<string, Totals>, nameOf: Map<string, string>): MenuItemAnalytics[] {
  return [...map.entries()].map(([menu_item_id, t]) => ({
    menu_item_id,
    item_name: nameOf.get(menu_item_id) ?? "",
    total_quantity_sold: t.quantity,
    total_revenue: t.revenue,
    order_count: t.lines,
    average_price: t.revenue / t.quantity,
  }));
}

/** What every dish sold, over all lines and over each kind's lines. Each list holds only dishes with lines in it. */
export function salesByKind(orders: readonly { items: readonly OrderItemDetail[] }[]): SalesByKind {
  const all = new Map<string, Totals>();
  const byKind: Record<DishKind, Map<string, Totals>> = { food: new Map(), drink: new Map() };
  const nameOf = new Map<string, string>();

  for (const order of orders) {
    for (const line of order.items) {
      nameOf.set(line.menu_item_id, line.item_name);
      add(all, line.menu_item_id, line);
      // Anything but 'food' or 'drink' (missing, or a value this code does not know) is unknown: All only.
      if (line.kind_at_order === "food" || line.kind_at_order === "drink") {
        add(byKind[line.kind_at_order], line.menu_item_id, line);
      }
    }
  }

  return {
    all: toDishes(all, nameOf),
    food: toDishes(byKind.food, nameOf),
    drink: toDishes(byKind.drink, nameOf),
  };
}
