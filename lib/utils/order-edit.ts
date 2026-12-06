// Helpers for changing the dishes of an order that already exists (a table's, or a takeaway's), shared by the two panels.

export type DishCount = { menu_item_id: string; size_id: string; quantity: number; to_go?: boolean };

/** A dish as it is sent to the server: the mark is only ever present as true. */
export type DishLine = { menu_item_id: string; size_id: string; quantity: number; to_go?: true };

/** One key per dish, size and way of eating (a dish to go is counted on its own, as the server keeps it a line of its own). */
export const dishKey = (menuItemId: string, sizeId: string, toGo = false): string => `${menuItemId}::${sizeId}${toGo ? "::go" : ""}`;

/** How many of each dish (menu item, size and to go or not) a list of lines holds. */
export function countByDish(lines: DishCount[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const l of lines) {
    if (l.quantity <= 0) continue;
    const key = dishKey(l.menu_item_id, l.size_id, l.to_go === true);
    counts.set(key, (counts.get(key) ?? 0) + l.quantity);
  }
  return counts;
}

/**
 * The server takes an edit as the whole list and cancels any waiting dish that is not in it. So a list built from the
 * order as it was when the panel opened would cancel a dish a guest's phone or another waiter added in the meantime.
 * Instead this person's own change (what they added or removed since the panel opened) is put on top of the order as
 * it is now, dish by dish. `othersChanged` says whether someone else changed the order while it was open.
 */
export function mergeEdit(
  start: Map<string, number>,
  mine: Map<string, number>,
  now: Map<string, number>,
): { items: DishLine[]; othersChanged: boolean } {
  const keys = [...new Set([...mine.keys(), ...now.keys(), ...start.keys()])];
  const items: DishLine[] = [];
  let othersChanged = false;
  for (const key of keys) {
    const before = start.get(key) ?? 0;
    const current = now.get(key) ?? 0;
    if (current !== before) othersChanged = true;
    const quantity = current + (mine.get(key) ?? 0) - before;
    if (quantity <= 0) continue;
    const [menu_item_id, size_id, mark] = key.split("::");
    items.push({ menu_item_id, size_id, quantity, ...(mark === "go" ? { to_go: true as const } : {}) });
  }
  return { items, othersChanged };
}
