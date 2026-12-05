// Helpers for changing the dishes of an order that already exists (a table's, or a takeaway's), shared by the two panels.

export type DishCount = { menu_item_id: string; size_id: string; quantity: number };

export const dishKey = (menuItemId: string, sizeId: string): string => `${menuItemId}::${sizeId}`;

/** How many of each dish (menu item and size) a list of lines holds. */
export function countByDish(lines: DishCount[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const l of lines) {
    if (l.quantity <= 0) continue;
    const key = dishKey(l.menu_item_id, l.size_id);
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
): { items: DishCount[]; othersChanged: boolean } {
  const keys = [...new Set([...mine.keys(), ...now.keys(), ...start.keys()])];
  const items: DishCount[] = [];
  let othersChanged = false;
  for (const key of keys) {
    const before = start.get(key) ?? 0;
    const current = now.get(key) ?? 0;
    if (current !== before) othersChanged = true;
    const quantity = current + (mine.get(key) ?? 0) - before;
    if (quantity <= 0) continue;
    const [menu_item_id, size_id] = key.split("::");
    items.push({ menu_item_id, size_id, quantity });
  }
  return { items, othersChanged };
}
