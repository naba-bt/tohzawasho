// The one place GST and service charge are worked out in TypeScript (billing 3/5, issue #157).
//
// The rule, confirmed for every new bill: GST and service charge are each calculated on the subtotal and rounded
// HALF-UP to 2 decimals (the chhertum), then added. Neither is charged on the other. Nu. 100.15 at 5% and 10% is
// 100.15 + 5.01 + 10.02 = 115.18 (5.0075 and 10.015 round up).
//
// The database does the same sum in `refreshOrder` with `round(numeric, 2)` (half away from zero, which is half-up for
// money that is never negative), so the stored total, the guest sheet, the staff screen, the receipt and the payment all
// show the same figure. Exactness: the sums below use whole chhertum and whole hundredths of a percent, so there is no
// floating-point rounding (a float 5.0075 might sit just below the half). No imports, so screens can use it too.

type Num = number | string | null | undefined;

/** Whole chhertum (1/100 Nu.). Prices and subtotals have at most 2 decimals, so the multiply-and-round is exact. */
export const toCents = (value: Num): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};

/** Whole chhertum back to Nu. */
export const fromCents = (cents: number): number => cents / 100;

/** A rate in whole hundredths of a percent (5 -> 500, 2.5 -> 250). Rates have at most 2 decimals. */
const toBasis = (rate: Num): number => {
  const n = Number(rate ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
};

/** cents x rate%, rounded half-up to whole chhertum, using integers only. */
const chargeCents = (cents: number, basis: number): number => {
  if (cents <= 0 || basis <= 0) return 0;
  // cents * basis / 10000, half-up: floor((2n + 10000) / 20000)
  return Math.floor((2 * cents * basis + 10000) / 20000);
};

export type Charges = {
  subtotal: number;
  gst: number;
  service_charge: number;
  total: number;
};

/** GST, service charge and the total for a subtotal, each charge rounded half-up to 2 decimals. */
export function chargesFor(subtotal: Num, gstRate: Num, serviceChargeRate: Num): Charges {
  const base = Math.max(0, toCents(subtotal));
  const gst = chargeCents(base, toBasis(gstRate));
  const service = chargeCents(base, toBasis(serviceChargeRate));
  return {
    subtotal: fromCents(base),
    gst: fromCents(gst),
    service_charge: fromCents(service),
    total: fromCents(base + gst + service),
  };
}

/** The bill total for a subtotal and the two rates (the figure every screen and the payment use). */
export const totalWithCharges = (subtotal: Num, gstRate: Num, serviceChargeRate: Num): number =>
  chargesFor(subtotal, gstRate, serviceChargeRate).total;

/** The version stored on every new payment's snapshot: which rules produced its figures. 1 = the rule above. */
export const CALC_POLICY_VERSION = 1;
