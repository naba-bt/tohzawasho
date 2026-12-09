// __tests__/takeaway-groups.test.ts
// The Takeaway view joins every row of a dish into one card and spreads a move over those rows. The shared list can
// hold several rows of one dish on a side (a note edited until two rows match stays two rows), so a card of 2 may be two
// rows of 1.
import { describe, expect, it } from "vitest";
import { groupLines, planMoves } from "@/components/customer-menu/takeaway-groups";
import type { PricedLine } from "@/components/customer-menu/useOrderList";

function row(key: string, qty: number, toGo = false, itemId = "momo", note: string | null = null): PricedLine {
  return {
    key,
    itemId,
    size: null,
    qty,
    note,
    item: { id: itemId, name: "Momo" },
    unitPrice: 100,
    soldOut: false,
    sizeGone: false,
    ...(toGo ? { toGo: true as const } : {}),
  } as unknown as PricedLine;
}

describe("the Takeaway view's dish cards", () => {
  it("joins every row of one dish, on both sides", () => {
    const [group, ...rest] = groupLines([row("a", 1), row("b", 1), row("c", 2, true), row("d", 1, false, "tea")]);
    expect(group).toMatchObject({ qty: 4, going: 2 });
    expect(group.eat.map((r) => r.key)).toEqual(["a", "b"]);
    expect(group.go.map((r) => r.key)).toEqual(["c"]);
    expect(rest).toHaveLength(1); // the other dish is its own card
  });

  it("keeps a dish with a different note as its own card", () => {
    expect(groupLines([row("a", 1), row("b", 1, false, "momo", "less spicy")])).toHaveLength(2);
  });

  it("takes a whole dish away from two eat-here rows of 1 (the same dish after a note edit)", () => {
    const [group] = groupLines([row("a", 1), row("b", 1)]);
    expect(planMoves(group, 2)).toEqual([
      { key: "a", toGo: true, pieces: 1 },
      { key: "b", toGo: true, pieces: 1 },
    ]);
  });

  it("brings pieces back from two take-away rows, as many rows as it takes", () => {
    const [group] = groupLines([row("a", 1, true), row("b", 2, true)]);
    expect(planMoves(group, 0)).toEqual([
      { key: "a", toGo: false, pieces: 1 },
      { key: "b", toGo: false, pieces: 2 },
    ]);
    expect(planMoves(group, 1)).toEqual([
      { key: "a", toGo: false, pieces: 1 },
      { key: "b", toGo: false, pieces: 1 },
    ]);
  });

  it("stops when the target is reached and never asks a row for more than it holds", () => {
    const [group] = groupLines([row("a", 3), row("b", 20)]);
    expect(planMoves(group, 2)).toEqual([{ key: "a", toGo: true, pieces: 2 }]);
    expect(planMoves(group, 5)).toEqual([
      { key: "a", toGo: true, pieces: 3 },
      { key: "b", toGo: true, pieces: 2 },
    ]);
  });

  it("moves nothing when the target is what is already going, and keeps the target between 0 and the quantity", () => {
    const [group] = groupLines([row("a", 1), row("b", 1, true)]);
    expect(planMoves(group, 1)).toEqual([]);
    expect(planMoves(group, 99)).toEqual([{ key: "a", toGo: true, pieces: 1 }]);
    expect(planMoves(group, -4)).toEqual([{ key: "b", toGo: false, pieces: 1 }]);
  });
});
