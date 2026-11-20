import { describe, expect, it } from "vitest";
import { billCard, sameBills } from "@/components/order/billCard";

// The blue "bill asked for" card on the owner's Tables screen (plan 9.1).

const now = Date.parse("2026-11-20T10:10:00.000Z");

describe("a table's bill card", () => {
  it("is blue only for a table with an order that asked", () => {
    expect(billCard(true, "2026-11-20T10:06:00.000Z", now)).toEqual({
      asked: true,
      label: "Bill asked for 4 min ago",
      hint: "Take payment, then close the table.",
    });
    expect(billCard(true, undefined, now)).toEqual({ asked: false });
    expect(billCard(false, "2026-11-20T10:06:00.000Z", now)).toEqual({ asked: false }); // an empty table asks for nothing
  });

  it("says just now for a request under a minute old", () => {
    expect(billCard(true, "2026-11-20T10:09:30.000Z", now)).toMatchObject({ asked: true, label: "Bill asked for just now" });
  });
});

describe("whether the answer changed", () => {
  it("is the same for the same tables and times, in any order", () => {
    expect(sameBills({}, {})).toBe(true);
    expect(sameBills({ a: "t1", b: "t2" }, { b: "t2", a: "t1" })).toBe(true);
  });

  it("differs when a table appears, goes, or asks again at another time", () => {
    expect(sameBills({}, { a: "t1" })).toBe(false);
    expect(sameBills({ a: "t1" }, {})).toBe(false);
    expect(sameBills({ a: "t1" }, { a: "t2" })).toBe(false);
    expect(sameBills({ a: "t1" }, { b: "t1" })).toBe(false);
  });
});
