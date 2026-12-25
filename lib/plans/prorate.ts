// lib/plans/prorate.ts
// What an upgrade from Basic to Premium costs part-way through a paid period (docs/plans/subscription-plans.md, section 6.5).
// Pure. The answer has the same three figures as an invoice (amount - credit = total), in whole Ngultrum.
//
// Two rules are kept here, and by a check on subscription_invoices: an upgrade is only priced while there are paid days left
// (in grace or after it, the restaurant gets a normal Premium invoice instead), and it is never priced at nothing.
import { PLAN_PRICES, type Period } from "@/lib/plans/prices";

export type UpgradeCharge =
  | { ok: true; amount: number; credit: number; total: number }
  // no_days_left: nothing is left of the paid period. credit_covers_price: the unused Basic days are worth as much as the
  // whole new price or more (a yearly Basic going to a monthly Premium), and a credit is never paid out.
  | { ok: false; reason: "no_days_left" | "credit_covers_price" };

/** The paid Basic days that are being replaced. `left` counts today, and may be more than one period (renewed early). */
export interface UnusedDays {
  period: Period;
  left: number;
  inPeriod: number;
}

function share(price: number, { left, inPeriod }: UnusedDays): number {
  if (!Number.isInteger(left) || !Number.isInteger(inPeriod) || inPeriod <= 0) throw new RangeError("Days must be whole, and a period at least one day");
  return Math.round((price * left) / inPeriod);
}

/** Premium for the days left, with the paid period kept as it is: the difference in price for those days. */
export function upgradeForDaysLeft(unused: UnusedDays): UpgradeCharge {
  if (unused.left <= 0) return { ok: false, reason: "no_days_left" };
  const amount = share(PLAN_PRICES.premium[unused.period] - PLAN_PRICES.basic[unused.period], unused);
  return { ok: true, amount, credit: 0, total: amount };
}

/** Premium for a new period that starts today: its full price, less what the unused Basic days had cost. */
export function upgradeToNewPeriod(newPeriod: Period, unused: UnusedDays): UpgradeCharge {
  if (unused.left <= 0) return { ok: false, reason: "no_days_left" };
  const amount = PLAN_PRICES.premium[newPeriod];
  const credit = share(PLAN_PRICES.basic[unused.period], unused);
  if (credit >= amount) return { ok: false, reason: "credit_covers_price" };
  return { ok: true, amount, credit, total: amount - credit };
}
