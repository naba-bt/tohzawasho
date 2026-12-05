import { afterEach, describe, expect, it } from "vitest";
import { hasSnapshot, paymentFigures } from "@/lib/billing/payment-figures";
import { checkoutDiscountsEnabled, combinedBillingEnabled } from "@/lib/billing/switches";
import { snapshotReceiptTotals } from "@/lib/utils/receipt";

// What a payment row is worth for reports and receipts (billing 2/5, issue #156): the snapshot when the payment has one,
// else today's calculation from the order. Decided per payment by whether a snapshot exists, never by date.

const order = { subtotal: 100, gst_rate: 5, service_charge_rate: 10 };

describe("paymentFigures without a snapshot (every old payment)", () => {
  it("takes the money received from the payment and works GST and service charge out from the order, as always", () => {
    expect(paymentFigures({ total_amount: 115 }, order)).toEqual({
      subtotal: 100,
      discount: 0,
      gst: 5,
      service_charge: 10,
      packaging: 0,
      net: 115,
      fromSnapshot: false,
    });
  });

  it("uses what was received, not what the order says, when they differ", () => {
    expect(paymentFigures({ total_amount: "115.17" }, { subtotal: "100.15", gst_rate: "5", service_charge_rate: "10" }).net).toBe(115.17);
  });

  it("treats a payment whose snapshot columns are null or missing as having none", () => {
    expect(hasSnapshot({})).toBe(false);
    expect(hasSnapshot({ calc_policy_version: null })).toBe(false);
    expect(paymentFigures({ total_amount: 115, calc_policy_version: null, gst_amount: null }, order).fromSnapshot).toBe(false);
  });
});

describe("paymentFigures with a snapshot", () => {
  // 1,000 less 10% = 900; GST 45; service charge 90; net 1,035.
  const snapshot = {
    total_amount: 1035,
    calc_policy_version: 1,
    subtotal_before_discount: 1000,
    discount_amount: 100,
    gst_amount: 45,
    service_charge_amount: 90,
    net_due: 1035,
  };

  it("uses the saved discount, charges and net due, and ignores what the order alone would give", () => {
    expect(paymentFigures(snapshot, { subtotal: 1000, gst_rate: 5, service_charge_rate: 10 })).toEqual({
      subtotal: 1000,
      discount: 100,
      gst: 45, // not 50: GST is on the discounted subtotal
      service_charge: 90, // not 100
      packaging: 0,
      net: 1035,
      fromSnapshot: true,
    });
  });

  it("carries a takeaway's packaging as its own figure, inside the net due and outside GST and the service charge", () => {
    const withPackaging = { ...snapshot, packaging_amount: 25, net_due: 1060, total_amount: 1060 };
    expect(paymentFigures(withPackaging, { subtotal: 1000, gst_rate: 5, service_charge_rate: 10 })).toMatchObject({
      gst: 45,
      service_charge: 90,
      packaging: 25,
      net: 1060,
    });
  });

  it("reads numbers that arrive as strings", () => {
    const figures = paymentFigures({ ...snapshot, net_due: "1035.00", gst_amount: "45.00" }, order);
    expect(figures.net).toBe(1035);
    expect(figures.gst).toBe(45);
  });

  it("adds a period that mixes old and snapshot payments", () => {
    const rows = [
      paymentFigures({ total_amount: 115 }, order),
      paymentFigures(snapshot, { subtotal: 1000, gst_rate: 5, service_charge_rate: 10 }),
    ];
    const sum = (pick: (f: (typeof rows)[number]) => number) => rows.reduce((total, f) => total + pick(f), 0);
    expect(sum((f) => f.net)).toBe(1150);
    expect(sum((f) => f.gst)).toBe(50); // 5 + 45
    expect(sum((f) => f.service_charge)).toBe(100); // 10 + 90
    expect(sum((f) => f.discount)).toBe(100);
  });
});

describe("snapshotReceiptTotals", () => {
  it("shows a discount as its own line, with no adjustment", () => {
    expect(
      snapshotReceiptTotals(
        { gst_rate: 5, service_charge_rate: 10 },
        { subtotal_before_discount: 1000, discount_amount: 100, gst_amount: 45, service_charge_amount: 90, net_due: 1035 },
      ),
    ).toEqual({
      subtotal: 1000,
      gst_rate: 5,
      gst_amount: 45,
      service_charge_rate: 10,
      service_charge_amount: 90,
      adjustment: 0,
      discount_amount: 100,
      total: 1035,
    });
  });
});

describe("the billing switches", () => {
  afterEach(() => {
    delete process.env.COMBINED_BILLING_ENABLED;
    delete process.env.CHECKOUT_DISCOUNTS_ENABLED;
  });

  it("are off by default", () => {
    expect(combinedBillingEnabled()).toBe(false);
    expect(checkoutDiscountsEnabled()).toBe(false);
  });

  it("are on only when the variable is exactly 'true', each on its own", () => {
    process.env.COMBINED_BILLING_ENABLED = "true";
    expect(combinedBillingEnabled()).toBe(true);
    expect(checkoutDiscountsEnabled()).toBe(false);

    process.env.CHECKOUT_DISCOUNTS_ENABLED = "true";
    expect(checkoutDiscountsEnabled()).toBe(true);

    for (const value of ["1", "TRUE", "True", "yes", " true", ""]) {
      process.env.COMBINED_BILLING_ENABLED = value;
      expect(combinedBillingEnabled()).toBe(false);
    }
  });
});
