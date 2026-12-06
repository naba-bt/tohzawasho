// A staff member's unsent order (issue #98): the Add Order panel keeps its cart in memory only, so a reload
// (for instance the one an "An update is ready" banner asks for) would lose it. The cart is saved as it changes
// and given back when the panel is opened again for the same table. Only NEW orders: an edit starts again from
// the order as the server has it, because a saved edit could overwrite a change someone else made since.
//
// Kept in the tab's session storage, not local storage: it does not outlive the tab, and a draft left on a
// shared phone is not offered to the next person who signs in on it. Storage is passed in so this is tested in
// node, and every read and write is guarded, because a browser may refuse storage altogether.

export type DraftItem = {
  line_id: string;
  menu_item_id: string;
  size_id: string;
  item_name: string;
  size_name: string;
  unit_price: number;
  quantity: number;
  status: "pending";
  /** Marked to go (kept if present; a draft from before the mark existed has none). */
  to_go?: true;
};

export type OrderDraft = { items: DraftItem[]; note: string };

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * A draft older than this is not offered. It only has to bridge a reload (an "An update is ready" banner, a dropped
 * connection), which takes minutes; kept longer it could come back for a different party at the same table.
 */
export const DRAFT_MAX_AGE_MS = 30 * 60 * 1000;
const MAX_ITEMS = 100;
const MAX_NOTE = 500;

const keyOf = (tableId: string) => `tzs_order_draft_${tableId}`;

const text = (v: unknown, max = 200): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

function validItem(v: unknown): v is DraftItem {
  if (!v || typeof v !== "object") return false;
  const i = v as Record<string, unknown>;
  return (
    text(i.line_id) &&
    text(i.menu_item_id) &&
    text(i.size_id) &&
    text(i.item_name) &&
    text(i.size_name) &&
    typeof i.unit_price === "number" &&
    Number.isFinite(i.unit_price) &&
    i.unit_price >= 0 &&
    typeof i.quantity === "number" &&
    Number.isInteger(i.quantity) &&
    i.quantity >= 1 &&
    i.quantity <= 999 &&
    i.status === "pending"
  );
}

export function clearOrderDraft(storage: DraftStorage | null, tableId: string): void {
  try {
    storage?.removeItem(keyOf(tableId));
  } catch {}
}

/** Saves the cart, or forgets it when there is nothing in it. */
export function saveOrderDraft(storage: DraftStorage | null, tableId: string, draft: OrderDraft, now = Date.now()): void {
  if (!storage) return;
  if (draft.items.length === 0 && draft.note.trim() === "") return clearOrderDraft(storage, tableId);
  try {
    storage.setItem(keyOf(tableId), JSON.stringify({ v: 1, savedAt: now, items: draft.items, note: draft.note }));
  } catch {}
}

/** The saved cart for this table, or null (nothing saved, too old, or not something this code wrote). */
export function loadOrderDraft(storage: DraftStorage | null, tableId: string, now = Date.now()): OrderDraft | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(keyOf(tableId));
    if (!raw) return null;
    const saved = JSON.parse(raw) as { v?: unknown; savedAt?: unknown; items?: unknown; note?: unknown };
    const fresh = saved.v === 1 && typeof saved.savedAt === "number" && now - saved.savedAt >= 0 && now - saved.savedAt <= DRAFT_MAX_AGE_MS;
    const items = Array.isArray(saved.items) && saved.items.length <= MAX_ITEMS && saved.items.every(validItem) ? (saved.items as DraftItem[]) : null;
    const note = typeof saved.note === "string" && saved.note.length <= MAX_NOTE ? saved.note : null;
    if (!fresh || !items || note === null || (items.length === 0 && note.trim() === "")) {
      clearOrderDraft(storage, tableId);
      return null;
    }
    return { items, note };
  } catch {
    clearOrderDraft(storage, tableId);
    return null;
  }
}

/** This tab's session storage, or null where the browser refuses it (or there is no browser). */
export function browserDraftStorage(): DraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}
