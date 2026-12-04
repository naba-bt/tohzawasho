// Which dishes are ordered together. Pure: no database, so every counting rule can be tested on its own.
//
// "Ordered together" means different dishes on the same paid order, across all its rounds. An order counts
// a combination once, however many portions, sizes or repeated lines it has, and a dish never pairs with
// itself. The order is the unit, so paying several tables together later can never join dishes of
// different tables: each order is looked at on its own.
import type { ItemCombinationAnalytics, OrderItemDetail } from "@/lib/types/order";

export type CombinationSize = 2 | 3;

export const COMBINATION_SIZES: readonly CombinationSize[] = [2, 3];
export const DEFAULT_COMBINATION_SIZE: CombinationSize = 2;
export const MAX_COMBINATION_LIMIT = 50;

/** Reads the `size` the browser sent. Anything but 2 or 3 is not a size (null), never quietly turned into 2. */
export function parseCombinationSize(value: string | null | undefined): CombinationSize | null {
  if (value === null || value === undefined) return DEFAULT_COMBINATION_SIZE;
  return value === "2" ? 2 : value === "3" ? 3 : null;
}

/** Reads the `limit` the browser sent: a whole number from 1 to MAX_COMBINATION_LIMIT, or null. */
export function parseCombinationLimit(value: string | null | undefined, fallback: number): number | null {
  if (value === null || value === undefined) return fallback;
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= MAX_COMBINATION_LIMIT ? n : null;
}

// Lines that are not on the bill. A paid order's lines should not hold any (held and cancelled lines are
// kept apart from the order's list), but a dish that was never served must not make a combination.
const NOT_ORDERED = new Set<string>(["held", "cancelled"]);

/** The different dishes on one order, by id, with the name each was ordered under (the first line's). */
function distinctDishes(items: readonly OrderItemDetail[]): Map<string, string> {
  const dishes = new Map<string, string>();
  for (const line of items) {
    if (NOT_ORDERED.has(line.status)) continue;
    if (!dishes.has(line.menu_item_id)) dishes.set(line.menu_item_id, line.item_name);
  }
  return dishes;
}

/**
 * The most common combinations of `size` different dishes. `orders` are the paid orders of the period: the
 * percentage is the orders holding the combination out of all of them, so it can never pass 100.
 * Ties keep a fixed order (by the sorted dish ids), so the list does not shuffle between loads.
 */
export function countCombinations(
  orders: readonly { items: readonly OrderItemDetail[] }[],
  size: CombinationSize,
  limit: number,
): ItemCombinationAnalytics[] {
  // Only a count per key is kept while counting: a busy year has many thousands of distinct combinations, and
  // the names are looked up for the few that are shown.
  const counts = new Map<string, number>();
  const nameOf = new Map<string, string>();

  for (const order of orders) {
    const dishes = distinctDishes(order.items ?? []);
    for (const [id, name] of dishes) if (!nameOf.has(id)) nameOf.set(id, name);
    if (dishes.size < size) continue;
    const ids = [...dishes.keys()].sort();

    // Every choice of `size` ids, in sorted order, so a combination always gets the same key.
    const pick = (start: number, chosen: string[]) => {
      if (chosen.length === size) {
        const key = chosen.join("+");
        counts.set(key, (counts.get(key) ?? 0) + 1);
        return;
      }
      for (let i = start; i < ids.length; i++) {
        chosen.push(ids[i]);
        pick(i + 1, chosen);
        chosen.pop();
      }
    };
    pick(0, []);
  }

  return [...counts.entries()]
    .sort(([keyA, a], [keyB, b]) => b - a || (keyA < keyB ? -1 : keyA > keyB ? 1 : 0))
    .slice(0, limit)
    .map(([key, count]) => ({
      key,
      items: key.split("+").map((id) => ({ id, name: nameOf.get(id) ?? "" })),
      combination_count: count,
      percentage: (count / orders.length) * 100,
    }));
}
