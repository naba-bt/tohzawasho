// A dish tapped before the guest has a place at the table (audit F12, issue #121). It is kept until they are let in and
// then added, so it has to survive a reload or a phone that went to sleep while the owner was answering. Kept in this
// tab's session storage, per table, for a short while: an old one must not appear on a list later. Pure apart from the
// storage passed in, so a test can use a plain object.

export type PendingDish = { itemId: string; size: string | null; qty: number; note: string | null; key: string; at: number };

export type DishStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** How long a dish tapped before admission is kept. The owner answers in a minute or two; after this it is forgotten. */
export const PENDING_DISH_MS = 30 * 60 * 1000;

const nameFor = (tableId: string) => `tzs_pending_dish_${tableId}`;

/** This tab's session storage, or null where it is blocked (a private window, or the server). */
export function browserDishStore(): DishStore | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function savePending(store: DishStore | null, tableId: string, dish: PendingDish): void {
  try {
    store?.setItem(nameFor(tableId), JSON.stringify(dish));
  } catch {
    // Storage full or blocked: the dish is still kept in memory, as before.
  }
}

export function clearPending(store: DishStore | null, tableId: string): void {
  try {
    store?.removeItem(nameFor(tableId));
  } catch {
    // Nothing to clear.
  }
}

/** The kept dish, or null when there is none, it is too old, or what is stored is not a dish. */
export function loadPending(store: DishStore | null, tableId: string, now: number): PendingDish | null {
  try {
    const raw = store?.getItem(nameFor(tableId));
    if (!raw) return null;
    const dish = JSON.parse(raw) as Partial<PendingDish> | null;
    const valid =
      dish !== null &&
      typeof dish === "object" &&
      typeof dish.itemId === "string" &&
      (dish.size === null || typeof dish.size === "string") &&
      typeof dish.qty === "number" &&
      Number.isFinite(dish.qty) &&
      (dish.note === null || typeof dish.note === "string") &&
      typeof dish.key === "string" &&
      typeof dish.at === "number";
    if (!valid) return clearPending(store ?? null, tableId), null;
    const kept = dish as PendingDish;
    if (now - kept.at > PENDING_DISH_MS || kept.at > now + 60_000) return clearPending(store ?? null, tableId), null;
    return kept;
  } catch {
    clearPending(store ?? null, tableId);
    return null;
  }
}

/**
 * What becomes of a kept dish when the server's answer about this phone arrives. At the table: add it. The first answer
 * after the page opened, for a guest who is neither at the table nor waiting to be let in (they were told no, the
 * table closed, or they never asked): forget it, so it cannot turn up on a list later. Any other answer: keep waiting.
 */
export function dishFate(input: { atTable: boolean; firstAnswer: boolean; waiting: boolean }): "add" | "keep" | "forget" {
  if (input.atTable) return "add";
  return input.firstAnswer && !input.waiting ? "forget" : "keep";
}
