import { describe, expect, it } from "vitest";
import { CALC_POLICY_VERSION, chargesFor, toCents, totalWithCharges } from "@/lib/billing/money";
import { totalWithCharges as basketTotal } from "@/lib/sessions/basket";
import { computeReceiptTotals } from "@/lib/utils/receipt";
import { isValidRequestId } from "@/lib/orders/checkout";
import { newRequestId } from "@/lib/client/checkout-request";

// The one rounding rule of billing 3/5 (issue #157): GST and service charge are each calculated on the subtotal and
// rounded half-up to 2 decimals, then added. The database does the same with round(numeric, 2) in refreshOrder; the
// database half of that is checked in checkout-requests-db.test.ts.

// An exact reference: decimal strings and BigInt, no floats.
function reference(subtotalCents: bigint, gstBasis: bigint, serviceBasis: bigint): bigint {
  const charge = (basis: bigint) => (BigInt(2) * subtotalCents * basis + BigInt(10000)) / BigInt(20000); // half-up of cents * basis / 10000
  return subtotalCents + charge(gstBasis) + charge(serviceBasis);
}

describe("GST and service charge on a bill", () => {
  it("Nu. 100.15 at 5% and 10% is 115.18, not 115.17", () => {
    expect(chargesFor(100.15, 5, 10)).toEqual({ subtotal: 100.15, gst: 5.01, service_charge: 10.02, total: 115.18 });
    expect(totalWithCharges(100.15, 5, 10)).toBe(115.18);
  });

  it("rounds each charge on its own, half up, and never charges one on the other", () => {
    // 5% of 10.10 = 0.505 -> 0.51 and 10% = 1.01 (not 0.50 as a float 0.505 might give)
    expect(chargesFor(10.1, 5, 10)).toMatchObject({ gst: 0.51, service_charge: 1.01, total: 11.62 });
    expect(chargesFor(100, 5, 10).total).toBe(115);
    expect(chargesFor(250, 0, 10).total).toBe(275);
    expect(chargesFor(250, 5, 0).total).toBe(262.5);
    expect(chargesFor(0, 5, 10).total).toBe(0);
  });

  it("is exact for every price the menu can hold up to Nu. 500.00 in chhertum steps, at the usual rates", () => {
    for (const [gst, service] of [[5, 10], [5, 0], [0, 10], [7.5, 2.25], [0, 0]] as const) {
      const gstBasis = BigInt(Math.round(gst * 100));
      const serviceBasis = BigInt(Math.round(service * 100));
      for (let cents = 0; cents <= 50000; cents += 1) {
        expect(toCents(totalWithCharges(cents / 100, gst, service))).toBe(Number(reference(BigInt(cents), gstBasis, serviceBasis)));
      }
    }
  });

  it("gives the same figure on every screen: the guest list, the staff bill and the receipt lines", () => {
    for (const subtotal of [100.15, 10.1, 99.99, 1234.55, 0.05]) {
      const expected = totalWithCharges(subtotal, 5, 10);
      expect(basketTotal(subtotal, 5, 10)).toBe(expected);
      expect(computeReceiptTotals(subtotal, 5, 10).total).toBe(expected);
      expect(computeReceiptTotals(subtotal, 5, 10).adjustment).toBe(0);
    }
  });

  it("an old payment that was charged the unrounded way still prints its own total, the difference as an adjustment", () => {
    // charged 115.17 before the rule; the receipt lines now say 115.18
    const receipt = computeReceiptTotals(100.15, 5, 10, 115.17);
    expect(receipt.total).toBe(115.17);
    expect(receipt.adjustment).toBe(-0.01);
  });

  it("ignores a rate that is missing or not a number, and a negative subtotal", () => {
    expect(chargesFor(100, null, undefined).total).toBe(100);
    expect(chargesFor(100, "x", 10).total).toBe(110);
    expect(chargesFor(-5, 5, 10).total).toBe(0);
  });

  it("the policy version written on every new payment is 1", () => {
    expect(CALC_POLICY_VERSION).toBe(1);
  });
});

describe("a checkout request id", () => {
  it("a generated id is one the server accepts", () => {
    for (let i = 0; i < 20; i++) expect(isValidRequestId(newRequestId())).toBe(true);
  });

  it("refuses a missing, short, long or odd id (a stale tab sends none)", () => {
    expect(isValidRequestId(undefined)).toBe(false);
    expect(isValidRequestId("")).toBe(false);
    expect(isValidRequestId("short")).toBe(false);
    expect(isValidRequestId("x".repeat(65))).toBe(false);
    expect(isValidRequestId("has spaces in it")).toBe(false);
    expect(isValidRequestId("12345678")).toBe(true);
  });
});
