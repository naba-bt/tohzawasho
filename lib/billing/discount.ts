// An occasional checkout discount (billing 5/5, issue #159): what the owner may type, how it is worked out, and how it
// is divided between the tables of a combined bill.
//
// The rules, confirmed 2026-11-30:
//   1. The discount comes off the item subtotal of ALL billable lines of the selected orders (held and cancelled lines are
//      not on the bill; no dish is left out).
//   2. It is worked out ONCE on the combined subtotal: the fixed Nu. amount, or subtotal x percentage rounded half-up once.
//   3. For several orders it is divided in proportion to each order's subtotal by LARGEST REMAINDER in whole chhertum
//      (Nu. 0.01), ties broken by order id. The shares add up to the discount exactly.
//   4. Each order then pays its subtotal minus its share, plus GST and service charge each calculated on that result at the
//      order's own stored rates and rounded half-up (lib/billing/money.ts#chargesFor).
//
// Everything here is whole chhertum and BigInt where a product could pass 2^53, so there is no floating-point rounding. No
// database and no React imports: the server and the screens both use it, so the preview can never differ from the payment.

import { fromCents, toCents } from "@/lib/billing/money";

export type DiscountType = "fixed" | "percent";

/** What the owner typed, checked: the value has at most 2 decimals, the reason is trimmed text. */
export type CheckedDiscount = { type: DiscountType; value: number; reason: string };

export const DISCOUNT_REASON_MIN = 3;
export const DISCOUNT_REASON_MAX = 100;
/** A fixed discount above this is a typing mistake (Nu. 10 million). */
export const DISCOUNT_FIXED_MAX = 10_000_000;

type Parsed = { ok: true; discount: CheckedDiscount } | { ok: false; error: string };

/**
 * Check what the browser sent. Strict on purpose: the screen limits what can be typed, but the server must not take its
 * word for it. Never rounds or caps: a value with more than 2 decimals, or one that is too large, is refused with a message.
 */
export function parseDiscountInput(raw: unknown): Parsed {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "The discount is not valid" };
  const { type, value, reason } = raw as { type?: unknown; value?: unknown; reason?: unknown };
  if (type !== "fixed" && type !== "percent") return { ok: false, error: "Choose Nu. or % for the discount" };

  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: "Enter a discount above zero" };
  // At most 2 decimals: the database column holds 2, and 5.005 must not quietly become 5.01.
  if (Math.abs(Math.round(n * 100) / 100 - n) > 1e-9) return { ok: false, error: "A discount can have at most 2 decimals" };
  const rounded = Math.round(n * 100) / 100;
  if (type === "percent" && rounded > 100) return { ok: false, error: "A percentage cannot be more than 100" };
  if (type === "fixed" && rounded > DISCOUNT_FIXED_MAX) return { ok: false, error: "That discount is too large" };

  if (typeof reason !== "string") return { ok: false, error: "Give a short reason for the discount" };
  const cleaned = reason.replace(/\s+/g, " ").trim();
  if (cleaned.length < DISCOUNT_REASON_MIN) return { ok: false, error: `The reason needs at least ${DISCOUNT_REASON_MIN} characters` };
  if (cleaned.length > DISCOUNT_REASON_MAX) return { ok: false, error: `The reason can be at most ${DISCOUNT_REASON_MAX} characters` };

  return { ok: true, discount: { type, value: rounded, reason: cleaned } };
}

/** The discount in whole chhertum for a combined subtotal: the fixed amount, or the percentage rounded half-up once. */
export function discountCents(subtotalCents: number, discount: Pick<CheckedDiscount, "type" | "value">): number {
  if (discount.type === "fixed") return toCents(discount.value);
  // subtotal x percent / 100, half-up, with the percentage in whole hundredths of a percent: floor((2 s p + 10000) / 20000)
  const basis = Math.round(discount.value * 100);
  return Number((BigInt(2) * BigInt(Math.max(0, subtotalCents)) * BigInt(basis) + BigInt(10000)) / BigInt(20000));
}

export type ShareInput = { id: string; subtotalCents: number };

/**
 * Divide `totalCents` between the orders in proportion to their subtotals, by largest remainder, ties by order id.
 * Every share is a whole number of chhertum, never more than that order's subtotal, and the shares add up to `totalCents`.
 * Returns null when the discount is more than the bill (nothing sensible to divide) or there is nothing to divide it over.
 */
export function allocateDiscount(orders: ShareInput[], totalCents: number): Map<string, number> | null {
  const subtotal = orders.reduce((sum, o) => sum + Math.max(0, o.subtotalCents), 0);
  if (orders.length === 0 || subtotal <= 0 || totalCents < 0 || totalCents > subtotal) return null;
  const S = BigInt(subtotal);
  const D = BigInt(totalCents);
  const rows = orders.map((o) => {
    const product = D * BigInt(Math.max(0, o.subtotalCents));
    return { id: o.id, floor: product / S, remainder: product % S };
  });
  let left = Number(D - rows.reduce((sum, r) => sum + r.floor, BigInt(0)));
  // The biggest remainders take the leftover chhertum; equal remainders go to the smaller order id.
  const ranked = [...rows].sort((a, b) => (a.remainder === b.remainder ? a.id.localeCompare(b.id) : a.remainder > b.remainder ? -1 : 1));
  const shares = new Map(rows.map((r) => [r.id, Number(r.floor)]));
  for (const r of ranked) {
    if (left <= 0) break;
    shares.set(r.id, (shares.get(r.id) ?? 0) + 1);
    left--;
  }
  return shares;
}

export type OrderDiscountInput = { id: string; subtotal: number };
export type OrderDiscounted = {
  id: string;
  /** This order's share of the discount, in Nu. */
  discount: number;
  /** The subtotal after the discount: what GST and service charge are calculated on. */
  discountedSubtotal: number;
};

export type DiscountOutcome =
  | { ok: true; totalDiscount: number; orders: OrderDiscounted[] }
  | { ok: false; error: string; /** The order that would be left at Nu. 0, when that is the problem. */ orderId?: string };

/**
 * Work the discount out over one or more orders. Refuses (never caps) a discount that is more than the bill, and one that
 * would leave any single order at Nu. 0, because every payment amount must be above zero.
 */
export function discountOrders(orders: OrderDiscountInput[], discount: CheckedDiscount): DiscountOutcome {
  const rows = orders.map((o) => ({ id: o.id, subtotalCents: Math.max(0, toCents(o.subtotal)) }));
  const subtotal = rows.reduce((sum, r) => sum + r.subtotalCents, 0);
  const total = discountCents(subtotal, discount);
  if (total <= 0) return { ok: false, error: "That discount comes to Nu. 0.00. Enter a larger discount" };
  if (total > subtotal) {
    return { ok: false, error: `The discount is more than the bill (Nu. ${fromCents(subtotal).toFixed(2)} before charges). Enter a smaller discount` };
  }
  const shares = allocateDiscount(rows, total);
  if (!shares) return { ok: false, error: "The discount could not be divided over the bill" };
  const result: OrderDiscounted[] = [];
  for (const r of rows) {
    const share = shares.get(r.id) ?? 0;
    if (share >= r.subtotalCents) return { ok: false, orderId: r.id, error: "That discount leaves nothing to pay. Enter a smaller discount" };
    result.push({ id: r.id, discount: fromCents(share), discountedSubtotal: fromCents(r.subtotalCents - share) });
  }
  return { ok: true, totalDiscount: fromCents(total), orders: result };
}
