import { describe, expect, it } from "vitest";
import { computeReceiptTotals, normalizeReceiptItems } from "@/lib/utils/receipt";
import { groupLines, mergeReceiptLines, orderLineKey, readyLineKey, receiptLineKey, stationLineKey } from "@/lib/utils/group-lines";
import { round2 } from "@/lib/utils/split-bill";

const station = (id: string, over: Partial<Parameters<typeof stationLineKey>[0]> & { quantity?: number } = {}) => ({
  id,
  menu_item_id: "ema",
  size_id: "reg",
  note: null as string | null,
  status: "pending",
  quantity: 1,
  ...over,
});

describe("one row per dish on a station ticket", () => {
  it("merges the same dish, size, note and state, and counts them", () => {
    const groups = groupLines([station("a"), station("b"), station("c", { quantity: 2 })], stationLineKey);
    expect(groups).toHaveLength(1);
    expect(groups[0].quantity).toBe(4);
    expect(groups[0].members.map((m) => m.id)).toEqual(["a", "b", "c"]);
  });

  it("never merges a started line with a waiting one, or lines with different notes or sizes", () => {
    const groups = groupLines(
      [station("a"), station("b", { status: "preparing" }), station("c", { note: "no chili" }), station("d", { size_id: "large" }), station("e")],
      stationLineKey,
    );
    expect(groups.map((g) => g.members.map((m) => m.id))).toEqual([["a", "e"], ["b"], ["c"], ["d"]]);
  });

  it("treats no note and an empty note as different only when the text differs", () => {
    expect(groupLines([station("a", { note: null }), station("b", { note: null })], stationLineKey)).toHaveLength(1);
    expect(groupLines([station("a", { note: null }), station("b", { note: "x" })], stationLineKey)).toHaveLength(2);
  });

  it("keeps the order of each dish's first line", () => {
    const groups = groupLines([station("a", { menu_item_id: "x" }), station("b", { menu_item_id: "y" }), station("c", { menu_item_id: "x" })], stationLineKey);
    expect(groups.map((g) => g.line.id)).toEqual(["a", "b"]);
  });
});

describe("one row per dish in the owner's order summary", () => {
  const item = (line_id: string | undefined, over: Record<string, unknown> = {}) => ({
    line_id,
    menu_item_id: "ema",
    size_id: "reg",
    unit_price: 180,
    note: undefined as string | undefined,
    status: "pending",
    quantity: 1,
    ...over,
  });

  it("merges identical lines and keeps the money the same", () => {
    const lines = [item("a"), item("b"), item("c", { quantity: 3 })];
    const [group] = groupLines(lines, orderLineKey);
    expect(group.quantity).toBe(5);
    expect(round2(group.line.unit_price * group.quantity)).toBe(round2(lines.reduce((s, l) => s + l.unit_price * l.quantity, 0)));
  });

  it("does not merge lines in different states, at different prices, or with notes that differ", () => {
    const groups = groupLines([item("a"), item("b", { status: "ready" }), item("c", { unit_price: 200 }), item("d", { note: "spicy" })], orderLineKey);
    expect(groups).toHaveLength(4);
  });

  it("never merges a line without an id (an old order)", () => {
    expect(groupLines([item(undefined), item(undefined)], orderLineKey)).toHaveLength(2);
  });
});

describe("one row per dish on the To serve list", () => {
  it("merges by name, size, note and station", () => {
    const ready = (id: string, over: Record<string, unknown> = {}) => ({ id, item_name: "Suja", size_name: "Regular", note: null, station: "bar", quantity: 1, ...over });
    const groups = groupLines([ready("a"), ready("b"), ready("c", { station: "kitchen" })], readyLineKey);
    expect(groups.map((g) => g.quantity)).toEqual([2, 1]);
  });
});

describe("one row per dish on the receipt", () => {
  const rows = [
    { line_id: "a", item_name: "Ema Datshi", size_name: "Regular", quantity: 1, unit_price: 180, subtotal: 180 },
    { line_id: "b", item_name: "Suja", size_name: "Regular", quantity: 1, unit_price: 60, subtotal: 60 },
    { line_id: "c", item_name: "Ema Datshi", size_name: "Regular", quantity: 1, unit_price: 180, subtotal: 180 },
    { line_id: "d", item_name: "Ema Datshi", size_name: "Large", quantity: 1, unit_price: 250, subtotal: 250 },
  ];

  it("prints the dish once with the count and the summed total", () => {
    const merged = mergeReceiptLines(rows);
    expect(merged.map((r) => [r.item_name, r.size_name, r.quantity, r.subtotal])).toEqual([
      ["Ema Datshi", "Regular", 2, 360],
      ["Suja", "Regular", 1, 60],
      ["Ema Datshi", "Large", 1, 250],
    ]);
  });

  it("does not move the receipt's subtotal or total", () => {
    const merged = mergeReceiptLines(rows);
    const sum = (list: typeof rows) => round2(list.reduce((s, r) => s + r.subtotal, 0));
    expect(sum(merged)).toBe(sum(rows));
    expect(computeReceiptTotals(sum(merged), 5, 10)).toEqual(computeReceiptTotals(sum(rows), 5, 10));
    // and a quantity times a price still equals the printed total on every row
    for (const r of merged) expect(round2(r.quantity * r.unit_price)).toBe(r.subtotal);
  });

  it("works on the receipt's own normalised lines and leaves single lines as they are", () => {
    const normalised = normalizeReceiptItems(rows);
    const merged = mergeReceiptLines(normalised);
    expect(merged).toHaveLength(3);
    expect(merged[1]).toBe(normalised[1]);
  });

  it("keeps two prices of the same dish apart", () => {
    const merged = mergeReceiptLines([rows[0], { ...rows[2], unit_price: 200, subtotal: 200 }]);
    expect(merged).toHaveLength(2);
    expect(receiptLineKey(merged[0])).not.toBe(receiptLineKey(merged[1]));
  });
});
