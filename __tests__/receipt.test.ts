import { describe, expect, it } from "vitest";
import type { PaymentParticipant } from "@/lib/types/order";
import {
  buildPaidByLines,
  computeReceiptTotals,
  normalizeReceiptItems,
} from "@/lib/utils/receipt";
import { round2 } from "@/lib/utils/split-bill";

describe("computeReceiptTotals", () => {
  it("adds GST and service charge to the subtotal", () => {
    expect(computeReceiptTotals(50, 5, 10)).toEqual({
      subtotal: 50,
      gst_rate: 5,
      gst_amount: 2.5,
      service_charge_rate: 10,
      service_charge_amount: 5,
      adjustment: 0,
      discount_amount: 0,
      total: 57.5,
    });
  });

  describe("with the amount that was paid", () => {
    it("matches the derived total when nothing changed (no adjustment)", () => {
      const totals = computeReceiptTotals(50, 5, 10, 57.5);
      expect(totals.total).toBe(57.5);
      expect(totals.adjustment).toBe(0);
    });

    it("accepts the numeric string Supabase returns for total_amount", () => {
      expect(computeReceiptTotals(50, 5, 10, "57.50").adjustment).toBe(0);
    });

    it("uses the paid amount as the total and prints the difference when the order changed", () => {
      // Order edited after payment: lines now say 60.00 + 3 + 6 = 69.00, but 57.50 was paid.
      const totals = computeReceiptTotals(60, 5, 10, 57.5);
      expect(totals.total).toBe(57.5);
      expect(totals.adjustment).toBe(-11.5);
      expect(
        round2(
          totals.subtotal +
            totals.gst_amount +
            totals.service_charge_amount +
            totals.adjustment,
        ),
      ).toBe(totals.total);
    });

    it("keeps a one-cent rounding difference visible instead of hiding it", () => {
      const totals = computeReceiptTotals(45.1, 7.5, 10, 53);
      expect(totals.total).toBe(53);
      expect(totals.adjustment).toBe(0.01);
    });

    it("falls back to the derived total when the paid amount is missing", () => {
      for (const missing of [null, undefined, ""]) {
        const totals = computeReceiptTotals(50, 5, 10, missing);
        expect(totals.total).toBe(57.5);
        expect(totals.adjustment).toBe(0);
      }
    });
  });

  it("handles odd prices and rates (45.10 at 7.5% GST and 10% service)", () => {
    const totals = computeReceiptTotals(45.1, 7.5, 10);
    expect(totals.gst_amount).toBe(3.38);
    expect(totals.service_charge_amount).toBe(4.51);
    expect(totals.total).toBe(52.99);
  });

  it.each([
    [33.33, 5, 10, 1.67, 3.33, 38.33],
    [0.5, 5, 10, 0.03, 0.05, 0.58],
    [1234.56, 5, 0, 61.73, 0, 1296.29],
  ])(
    "rounds a subtotal of %s (GST rate %s, service rate %s)",
    (subtotal, gst, service, gstAmount, serviceAmount, total) => {
      const totals = computeReceiptTotals(subtotal, gst, service);
      expect(totals.gst_amount).toBe(gstAmount);
      expect(totals.service_charge_amount).toBe(serviceAmount);
      expect(totals.total).toBe(total);
    },
  );

  it("charges nothing extra when both rates are zero", () => {
    const totals = computeReceiptTotals(120, 0, 0);
    expect(totals.gst_amount).toBe(0);
    expect(totals.service_charge_amount).toBe(0);
    expect(totals.total).toBe(120);
  });

  it("accepts the numeric strings Supabase returns, and treats missing values as 0", () => {
    expect(computeReceiptTotals("50", "5", "10").total).toBe(57.5);
    expect(computeReceiptTotals(null, undefined, "").total).toBe(0);
  });

  it("always prints lines that add up to the printed total", () => {
    for (let cents = 1; cents <= 5000; cents += 37) {
      for (const [gst, service] of [
        [0, 0],
        [5, 10],
        [7.5, 10],
        [13, 2.5],
      ]) {
        const t = computeReceiptTotals(cents / 100, gst, service);
        expect(t.total).toBe(
          round2(t.subtotal + t.gst_amount + t.service_charge_amount),
        );
      }
    }
  });
});

describe("normalizeReceiptItems", () => {
  it("returns nothing for non-array input", () => {
    expect(normalizeReceiptItems(null)).toEqual([]);
    expect(normalizeReceiptItems({})).toEqual([]);
    expect(normalizeReceiptItems("x")).toEqual([]);
  });

  it("keeps ordered lines with their line_id and rounds money", () => {
    expect(
      normalizeReceiptItems([
        {
          line_id: "l1",
          item_name: "Ema Datshi",
          size_name: "Large",
          quantity: 2,
          unit_price: "150.005",
          subtotal: 300.01,
        },
      ]),
    ).toEqual([
      {
        line_id: "l1",
        item_name: "Ema Datshi",
        size_name: "Large",
        quantity: 2,
        unit_price: 150.01,
        subtotal: 300.01,
      },
    ]);
  });

  it("drops lines with zero or missing quantity", () => {
    const items = normalizeReceiptItems([
      { item_name: "A", quantity: 0, unit_price: 10 },
      { item_name: "B", unit_price: 10 },
      { item_name: "C", quantity: 1, unit_price: 10 },
    ]);
    expect(items.map((i) => i.item_name)).toEqual(["C"]);
  });

  it("fills defaults and computes a missing subtotal", () => {
    expect(normalizeReceiptItems([{ quantity: 3, unit_price: 45.5 }])).toEqual([
      {
        line_id: undefined,
        item_name: "Unknown item",
        size_name: "Regular",
        quantity: 3,
        unit_price: 45.5,
        subtotal: 136.5,
      },
    ]);
  });
});

describe("buildPaidByLines", () => {
  const person = (
    overrides: Partial<PaymentParticipant>,
  ): PaymentParticipant => ({
    participant_id: "p",
    person_index: 1,
    phone_number: "17000000",
    journal_number: null,
    bank_name: "Cash",
    amount: 0,
    ...overrides,
  });

  it("returns nothing when there are no participants", () => {
    expect(buildPaidByLines(null)).toEqual([]);
    expect(buildPaidByLines(undefined)).toEqual([]);
    expect(buildPaidByLines([])).toEqual([]);
  });

  it("orders split-bill payers by person_index", () => {
    const lines = buildPaidByLines([
      person({ person_index: 3, amount: 10 }),
      person({ person_index: 1, amount: 30 }),
      person({ person_index: 2, amount: 20 }),
    ]);
    expect(lines.map((l) => l.person_index)).toEqual([1, 2, 3]);
    expect(lines.map((l) => l.amount)).toEqual([30, 20, 10]);
  });

  it("never exposes phone numbers, and only shows journal numbers for non-cash", () => {
    const lines = buildPaidByLines([
      person({ person_index: 1, bank_name: "Cash", journal_number: "J1" }),
      person({ person_index: 2, bank_name: "mBOB", journal_number: "TXN9" }),
      person({ person_index: 3, bank_name: "goBOB", journal_number: "" }),
    ]);
    expect(lines).toEqual([
      { person_index: 1, bank_name: "Cash", journal_number: null, amount: 0 },
      { person_index: 2, bank_name: "mBOB", journal_number: "TXN9", amount: 0 },
      { person_index: 3, bank_name: "goBOB", journal_number: null, amount: 0 },
    ]);
    for (const line of lines) expect(line).not.toHaveProperty("phone_number");
  });

  it("numbers payers by position when person_index is missing, and rounds amounts", () => {
    const lines = buildPaidByLines([
      person({ person_index: 0, amount: 33.333 }),
      person({ person_index: 0, amount: 66.667 }),
    ]);
    expect(lines.map((l) => l.person_index)).toEqual([1, 2]);
    expect(lines.map((l) => l.amount)).toEqual([33.33, 66.67]);
  });
});
