// What an owner types as a price, checked strictly. parseFloat would read "12abc" as 12 and "1,200" as 1, and
// a dish would be saved at the wrong price without a word. A price is a plain number, optionally with
// thousands separators in the right places ("1,200"), up to two decimals, never negative, never absurd.

/** The highest price the menu accepts (Nu.). Far above any dish; it only stops a slip of the finger. */
export const MAX_PRICE = 1_000_000;

const PLAIN = /^\d+(\.\d{1,2})?$/;
const GROUPED = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/;

/** The number the text means, or null when it is not a clean, sensible price. */
export function parsePriceInput(text: string): number | null {
  const t = text.trim();
  if (!PLAIN.test(t) && !GROUPED.test(t)) return null;
  const n = Number(t.replace(/,/g, ""));
  return isValidPrice(n) ? n : null;
}

/** A price the server will store: a finite number from 0 up to MAX_PRICE. */
export function isValidPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_PRICE;
}
