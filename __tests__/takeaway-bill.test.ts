import { describe, expect, it } from "vitest";
import { takeawayBill, takeawayStage, type PackagingLine } from "@/components/order/takeaway/bill";
import { chargesFor } from "@/lib/billing/money";

// The takeaway screens show the same bill the server works out (lib/billing/money.ts): GST and service charge on the
// dishes only, each rounded half-up, packaging added on top and nothing for packaging given free.

const dish = (unit_price: number, quantity: number, status = "pending") => ({ unit_price, quantity, status }) as never;
const box = (price: number, count: number): PackagingLine => ({ id: `b${price}`, name: "Box", price, count });

describe("takeawayBill", () => {
  it("charges GST and service on the dishes, then adds packaging", () => {
    const bill = takeawayBill({ items: [dish(220, 1)], packaging: [box(15, 1)], packagingWaived: false }, { gst: 5, service: 10 });
    expect(bill).toEqual({ dishes: 220, service: 22, gst: 11, packaging: 15, packagingFull: 15, total: 268 });
  });

  it("rounds each charge half-up, the way the server does", () => {
    const rates = { gst: 5, service: 10 };
    const bill = takeawayBill({ items: [dish(100.15, 1)], packaging: [], packagingWaived: false }, rates);
    expect(bill.gst).toBe(5.01);
    expect(bill.service).toBe(10.02);
    expect(bill.total).toBe(chargesFor(100.15, 5, 10).total);
  });

  it("charges nothing for packaging given free, and still says what it would have cost", () => {
    const bill = takeawayBill({ items: [dish(100, 2)], packaging: [box(25, 2)], packagingWaived: true }, { gst: 0, service: 0 });
    expect(bill).toMatchObject({ dishes: 200, packaging: 0, packagingFull: 50, total: 200 });
  });

  it("does not tax packaging and has no rates to apply when the restaurant has none", () => {
    const bill = takeawayBill({ items: [dish(50, 2)], packaging: [box(10, 3)], packagingWaived: false }, { gst: 0, service: 0 });
    expect(bill.total).toBe(130);
  });
});

describe("takeawayStage", () => {
  it("is cooking until every dish is ready, ready until every dish is handed over, then handed", () => {
    expect(takeawayStage({ items: [dish(1, 1, "ready"), dish(1, 1, "preparing")] })).toBe("cooking");
    expect(takeawayStage({ items: [dish(1, 1, "ready"), dish(1, 1, "served")] })).toBe("ready");
    expect(takeawayStage({ items: [dish(1, 1, "served")] })).toBe("handed");
    expect(takeawayStage({ items: [] })).toBe("cooking");
  });
});
