import { describe, expect, it } from "vitest";
import { chargesFor } from "@/lib/billing/money";
import { allocateDiscount, discountCents, discountOrders, parseDiscountInput } from "@/lib/billing/discount";

// The rules of billing 5/5 (#159): one discount on the combined subtotal, divided by largest remainder, each order's
// charges worked out on its own discounted subtotal.

const fixed = (value: number, reason = "Regular guest") => ({ type: "fixed" as const, value, reason });
const percent = (value: number, reason = "Regular guest") => ({ type: "percent" as const, value, reason });

describe("what the owner may type", () => {
  it("accepts a fixed amount or a percentage with a reason, and cleans the reason", () => {
    expect(parseDiscountInput({ type: "fixed", value: 50, reason: "  Birthday   guest " })).toEqual({
      ok: true,
      discount: { type: "fixed", value: 50, reason: "Birthday guest" },
    });
    expect(parseDiscountInput({ type: "percent", value: "12.5", reason: "Staff meal" })).toMatchObject({ ok: true, discount: { type: "percent", value: 12.5 } });
  });

  it("refuses zero, negative, non-numeric, non-finite and too-precise values", () => {
    for (const value of [0, -5, "abc", "", NaN, Infinity, null, undefined, {}, 5.005, "0.001"]) {
      expect(parseDiscountInput({ type: "fixed", value, reason: "Regular guest" }), String(value)).toMatchObject({ ok: false });
    }
  });

  it("refuses a percentage above 100 and a silly fixed amount, never capping them", () => {
    expect(parseDiscountInput({ type: "percent", value: 100.01, reason: "Regular guest" })).toMatchObject({ ok: false });
    expect(parseDiscountInput({ type: "percent", value: 100, reason: "Regular guest" })).toMatchObject({ ok: true });
    expect(parseDiscountInput({ type: "fixed", value: 10_000_001, reason: "Regular guest" })).toMatchObject({ ok: false });
  });

  it("needs a short reason, 3 to 100 characters", () => {
    expect(parseDiscountInput({ type: "fixed", value: 5, reason: "ab" })).toMatchObject({ ok: false });
    expect(parseDiscountInput({ type: "fixed", value: 5, reason: "   " })).toMatchObject({ ok: false });
    expect(parseDiscountInput({ type: "fixed", value: 5 })).toMatchObject({ ok: false });
    expect(parseDiscountInput({ type: "fixed", value: 5, reason: 42 })).toMatchObject({ ok: false });
    expect(parseDiscountInput({ type: "fixed", value: 5, reason: "x".repeat(100) })).toMatchObject({ ok: true });
    expect(parseDiscountInput({ type: "fixed", value: 5, reason: "x".repeat(101) })).toMatchObject({ ok: false });
  });

  it("refuses anything that is not a discount object or has an unknown type", () => {
    for (const raw of [null, undefined, "10%", 10, [], { type: "free", value: 5, reason: "Regular guest" }, { value: 5, reason: "Regular guest" }]) {
      expect(parseDiscountInput(raw)).toMatchObject({ ok: false });
    }
  });
});

describe("the discount on the combined subtotal", () => {
  it("takes the fixed amount, or the percentage rounded half-up once", () => {
    expect(discountCents(100000, { type: "fixed", value: 25.5 })).toBe(2550);
    expect(discountCents(100000, { type: "percent", value: 10 })).toBe(10000);
    expect(discountCents(2010, { type: "percent", value: 10 })).toBe(201); // 10% of 20.10 = 2.01
    expect(discountCents(1005, { type: "percent", value: 10 })).toBe(101); // 100.5 chhertum rounds up
    expect(discountCents(1004, { type: "percent", value: 10 })).toBe(100); // 100.4 rounds down
    expect(discountCents(333, { type: "percent", value: 33.33 })).toBe(111); // 110.9889
  });
});

describe("dividing a discount over several orders by largest remainder", () => {
  it("adds up to the discount exactly, with ties going to the smaller order id", () => {
    // 10% off two 10.05 subtotals: 2.01 = 1.01 + 1.00 (rounding each separately would give 2.02)
    const shares = allocateDiscount(
      [
        { id: "b", subtotalCents: 1005 },
        { id: "a", subtotalCents: 1005 },
      ],
      201,
    )!;
    expect(shares.get("a")).toBe(101);
    expect(shares.get("b")).toBe(100);
  });

  it("gives the leftover chhertum to the biggest remainders", () => {
    // 100 over 1 : 2 : 3 (6000 chhertum): exact quotas 16.67, 33.33, 50.00 -> floors 16, 33, 50 -> the 1 left goes to .67
    const shares = allocateDiscount(
      [
        { id: "x", subtotalCents: 1000 },
        { id: "y", subtotalCents: 2000 },
        { id: "z", subtotalCents: 3000 },
      ],
      100,
    )!;
    expect([shares.get("x"), shares.get("y"), shares.get("z")]).toEqual([17, 33, 50]);
  });

  it("always adds up and never gives an order more than its own subtotal", () => {
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let round = 0; round < 300; round++) {
      const count = 1 + Math.floor(rand() * 6);
      const orders = Array.from({ length: count }, (_, i) => ({ id: `o${i}`, subtotalCents: 1 + Math.floor(rand() * 90000) }));
      const subtotal = orders.reduce((sum, o) => sum + o.subtotalCents, 0);
      const total = Math.floor(rand() * subtotal);
      const shares = allocateDiscount(orders, total)!;
      expect([...shares.values()].reduce((a, b) => a + b, 0)).toBe(total);
      for (const o of orders) expect(shares.get(o.id)!).toBeLessThanOrEqual(o.subtotalCents);
    }
  });

  it("does not lose precision on very large bills", () => {
    const orders = [
      { id: "a", subtotalCents: 9_000_000_000_001 },
      { id: "b", subtotalCents: 7_000_000_000_003 },
    ];
    const total = 5_000_000_000_007;
    const shares = allocateDiscount(orders, total)!;
    expect(shares.get("a")! + shares.get("b")!).toBe(total);
  });

  it("refuses a discount bigger than the bill and an empty bill", () => {
    expect(allocateDiscount([{ id: "a", subtotalCents: 100 }], 101)).toBeNull();
    expect(allocateDiscount([], 0)).toBeNull();
    expect(allocateDiscount([{ id: "a", subtotalCents: 0 }], 0)).toBeNull();
  });
});

describe("a discount over orders", () => {
  it("1,000 subtotal, 10% off, 5% GST, 10% service charge = 900 + 45 + 90 = 1,035", () => {
    const out = discountOrders([{ id: "a", subtotal: 1000 }], percent(10));
    expect(out).toMatchObject({ ok: true, totalDiscount: 100 });
    if (!out.ok) return;
    const charges = chargesFor(out.orders[0].discountedSubtotal, 5, 10);
    expect([charges.subtotal, charges.gst, charges.service_charge, charges.total]).toEqual([900, 45, 90, 1035]);
  });

  it("10% off two 10.05 subtotals is 2.01 = 1.01 + 1.00", () => {
    const out = discountOrders(
      [
        { id: "a", subtotal: 10.05 },
        { id: "b", subtotal: 10.05 },
      ],
      percent(10),
    );
    expect(out).toMatchObject({ ok: true, totalDiscount: 2.01 });
    if (!out.ok) return;
    expect(out.orders.map((o) => o.discount)).toEqual([1.01, 1]);
  });

  it("refuses a discount that is more than the bill, naming the bill", () => {
    const out = discountOrders([{ id: "a", subtotal: 100 }], fixed(100.01));
    expect(out).toMatchObject({ ok: false, error: expect.stringMatching(/more than the bill \(Nu\. 100\.00/) });
  });

  it("refuses a discount that leaves any single order at Nu. 0, and says which", () => {
    expect(discountOrders([{ id: "a", subtotal: 100 }], percent(100))).toMatchObject({ ok: false, orderId: "a" });
    expect(discountOrders([{ id: "a", subtotal: 100 }], fixed(100))).toMatchObject({ ok: false, orderId: "a" });
    // 99.99% of a tiny bill leaves one chhertum: still payable at Nu. 0.01 plus nothing
    expect(discountOrders([{ id: "a", subtotal: 0.01 }, { id: "b", subtotal: 100 }], fixed(100.01))).toMatchObject({ ok: false });
    // near 100% over two orders can take one order to zero through the shares
    const near = discountOrders(
      [
        { id: "a", subtotal: 0.02 },
        { id: "b", subtotal: 1000 },
      ],
      percent(99.999),
    );
    expect(near.ok === false || near.orders.every((o) => o.discountedSubtotal > 0)).toBe(true);
  });

  it("refuses a discount that rounds to nothing", () => {
    expect(discountOrders([{ id: "a", subtotal: 0.04 }], percent(10))).toMatchObject({ ok: false, error: expect.stringMatching(/Nu\. 0\.00/) });
  });

  it("works each order's charges at its own rates on its own discounted subtotal", () => {
    const out = discountOrders(
      [
        { id: "a", subtotal: 100 },
        { id: "b", subtotal: 300 },
      ],
      fixed(40),
    );
    expect(out).toMatchObject({ ok: true, totalDiscount: 40 });
    if (!out.ok) return;
    expect(out.orders.map((o) => [o.discount, o.discountedSubtotal])).toEqual([
      [10, 90],
      [30, 270],
    ]);
    expect(chargesFor(90, 0, 10).total).toBe(99); // table A: service charge only
    expect(chargesFor(270, 5, 10).total).toBe(310.5); // table B: GST and service charge
  });
});
