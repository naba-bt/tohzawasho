import { describe, expect, it, vi } from "vitest";

// Food to take away from a table's order: a dish marked "to go" is a line of its own (it is never merged with the same dish
// eaten here), and every place that keys, groups, counts or words lines must keep the two apart. The database side (the
// column, the packaging on a table's bill) is in takeaway-schema-db.test.ts and order-lines-db.test.ts.

vi.mock("@/lib/db", () => ({
  pool: { query: vi.fn() },
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}));

import { hashPlacement, lineKey, marksNewToGo, parseLineKey, planLineEdit, type LineRow, type LineSnapshot, type NewLine } from "@/lib/orders/service";
import { packagingOnlyShrinks } from "@/lib/orders/takeaway";
import { lineDelta } from "@/lib/orders/line-delta";
import { orderLineKey, stationLineKey } from "@/lib/utils/group-lines";
import { countByDish, dishKey, mergeEdit } from "@/lib/utils/order-edit";
import { loadOrderDraft, saveOrderDraft, type DraftItem, type DraftStorage } from "@/lib/client/order-draft";

const row = (over: Partial<LineRow> & { id: string }): LineRow => ({
  legacy_line_id: null,
  menu_item_id: "momo",
  size_id: "momo-r",
  item_name: "Momo",
  size_name: "Regular",
  unit_price: 100,
  quantity: 1,
  status: "pending",
  note: null,
  station: "kitchen",
  ...over,
});

const snap = (menu_item_id: string, size_id: string, unit_price: number, name = "Dish"): LineSnapshot => ({
  menu_item_id,
  size_id,
  item_name: name,
  size_name: "Regular",
  unit_price,
});

describe("lineKey and parseLineKey", () => {
  it("give a dish to go a key of its own, and read it back", () => {
    expect(lineKey("momo", "momo-r")).toBe("momo::momo-r");
    expect(lineKey("momo", "momo-r", false)).toBe("momo::momo-r");
    expect(lineKey("momo", "momo-r", true)).toBe("momo::momo-r::go");
    expect(parseLineKey("momo::momo-r")).toEqual({ menu_item_id: "momo", size_id: "momo-r", to_go: false });
    expect(parseLineKey("momo::momo-r::go")).toEqual({ menu_item_id: "momo", size_id: "momo-r", to_go: true });
  });
});

describe("hashPlacement with a dish to go", () => {
  const eaten: NewLine[] = [{ ...snap("momo", "momo-r", 100), quantity: 2 }];
  const packed: NewLine[] = [{ ...snap("momo", "momo-r", 100), quantity: 2, to_go: true }];

  it("is different for the same dish to go, so a retry of one is never taken for the other", () => {
    expect(hashPlacement({ tableId: "t1", specialNote: null, lines: packed })).not.toBe(hashPlacement({ tableId: "t1", specialNote: null, lines: eaten }));
  });

  it("is what it always was for an order with nothing to go", () => {
    expect(hashPlacement({ tableId: "t1", specialNote: null, lines: eaten })).toBe(
      hashPlacement({ tableId: "t1", specialNote: null, lines: eaten.map((l) => ({ ...l, to_go: undefined })) }),
    );
  });
});

describe("planLineEdit with dishes to go", () => {
  const fresh = new Map<string, LineSnapshot>([[lineKey("momo", "momo-r"), snap("momo", "momo-r", 120, "Momo")]]);
  const want = (quantity: number, to_go?: true) => ({ menu_item_id: "momo", size_id: "momo-r", quantity, ...(to_go ? { to_go } : {}) });

  it("adds a dish to go as a new line beside the same dish eaten here", () => {
    const result = planLineEdit([row({ id: "a", quantity: 2 })], [want(2), want(1, true)], fresh);
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.plan.cancelIds).toEqual([]);
    expect(result.plan.inserts).toEqual([{ ...snap("momo", "momo-r", 120, "Momo"), quantity: 1, to_go: true }]);
  });

  it("keeps a pending line to go apart, and cancels it when it is no longer asked for", () => {
    const current = [row({ id: "a", quantity: 1 }), row({ id: "b", quantity: 1, to_go: true })];
    const same = planLineEdit(current, [want(1), want(1, true)], fresh);
    expect(same).toMatchObject({ ok: true });
    if (!same.ok) return;
    expect(same.plan.cancelIds).toEqual([]);
    expect(same.plan.inserts).toEqual([]);

    const dropped = planLineEdit(current, [want(1)], fresh);
    expect(dropped).toMatchObject({ ok: true });
    if (!dropped.ok) return;
    expect(dropped.plan.cancelIds).toEqual(["b"]);
  });

  it("never lets a served line to go be taken away by asking for fewer of the same dish eaten here", () => {
    const current = [row({ id: "a", quantity: 1, status: "served", to_go: true }), row({ id: "b", quantity: 2 })];
    const result = planLineEdit(current, [want(1), want(1, true)], fresh);
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    // One of the two eaten-here portions is given up; the served line to go stays.
    expect(result.plan.cancelIds).toEqual([]);
    expect(result.plan.updates).toEqual([expect.objectContaining({ id: "b", quantity: 1 })]);
  });
});

describe("telling a dish to go from the same dish eaten here", () => {
  const base = { menu_item_id: "momo", size_id: "momo-r", note: null, status: "pending" };

  it("never groups them on a station ticket or in the order summary", () => {
    expect(stationLineKey({ ...base, to_go: true })).not.toBe(stationLineKey(base));
    expect(stationLineKey({ ...base, to_go: true })).toBe(stationLineKey({ ...base, to_go: true }));
    const summary = { menu_item_id: "momo", size_id: "momo-r", status: "pending", line_id: "l1", unit_price: 100 };
    expect(orderLineKey({ ...summary, to_go: true })).not.toBe(orderLineKey(summary));
  });

  it("words them differently in the activity log", () => {
    const line = (to_go: boolean | undefined, quantity: number) => ({ item_name: "Momo", size_name: "Regular", quantity, to_go });
    expect(lineDelta([line(undefined, 1)], [line(undefined, 1), line(true, 2)])).toEqual({ added: ["2 × Momo (Regular) (takeaway)"], removed: [] });
  });
});

describe("counting and merging an edit with dishes to go", () => {
  it("counts a dish to go on its own", () => {
    const counts = countByDish([
      { menu_item_id: "momo", size_id: "r", quantity: 2 },
      { menu_item_id: "momo", size_id: "r", quantity: 1, to_go: true },
    ]);
    expect(counts.get(dishKey("momo", "r"))).toBe(2);
    expect(counts.get(dishKey("momo", "r", true))).toBe(1);
  });

  it("puts this person's change on top of the order as it is now, keeping the mark", () => {
    const start = countByDish([{ menu_item_id: "momo", size_id: "r", quantity: 1 }]);
    const mine = countByDish([
      { menu_item_id: "momo", size_id: "r", quantity: 1 },
      { menu_item_id: "momo", size_id: "r", quantity: 1, to_go: true },
    ]);
    // Meanwhile someone else added one more momo eaten here.
    const now = countByDish([{ menu_item_id: "momo", size_id: "r", quantity: 2 }]);
    const merged = mergeEdit(start, mine, now);
    expect(merged.othersChanged).toBe(true);
    expect(merged.items).toEqual(
      expect.arrayContaining([
        { menu_item_id: "momo", size_id: "r", quantity: 2 },
        { menu_item_id: "momo", size_id: "r", quantity: 1, to_go: true },
      ]),
    );
    expect(merged.items).toHaveLength(2);
  });
});

describe("an unsent order that is given back after a reload", () => {
  const memory = (): DraftStorage & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    };
  };

  it("keeps the dish marked to go", () => {
    const storage = memory();
    const item: DraftItem = {
      line_id: "new-1",
      menu_item_id: "momo",
      size_id: "r",
      item_name: "Momo",
      size_name: "Regular",
      unit_price: 100,
      quantity: 1,
      status: "pending",
      to_go: true,
    };
    saveOrderDraft(storage, "t1", { items: [item], note: "" });
    expect(loadOrderDraft(storage, "t1")?.items[0]?.to_go).toBe(true);
  });
});

describe("marksNewToGo (an edit while takeaway is switched off)", () => {
  const held = [{ menu_item_id: "momo", size_id: "momo-r", to_go: true }, { menu_item_id: "tea", size_id: "tea-r" }];
  const want = (menu_item_id: string, size_id: string, to_go?: true, quantity = 1) => ({ menu_item_id, size_id, quantity, ...(to_go ? { to_go } : {}) });

  it("lets a dish that is already to go stay, and be changed", () => {
    expect(marksNewToGo([want("momo", "momo-r", true, 3)], held)).toBe(false);
  });
  it("refuses a different dish marked to go, even when the order already holds one to go", () => {
    expect(marksNewToGo([want("momo", "momo-r", true), want("tea", "tea-r", true)], held)).toBe(true);
    expect(marksNewToGo([want("momo", "momo-l", true)], held)).toBe(true);
  });
  it("refuses a dish held only eaten here, now marked to go", () => {
    expect(marksNewToGo([want("tea", "tea-r", true)], held)).toBe(true);
  });
  it("ignores dishes eaten here and lines asked for in a quantity of nothing", () => {
    expect(marksNewToGo([want("tea", "tea-r")], held)).toBe(false);
    expect(marksNewToGo([want("tea", "tea-r", true, 0)], held)).toBe(false);
  });
  it("refuses any dish to go on an order that holds none", () => {
    expect(marksNewToGo([want("momo", "momo-r", true)], [])).toBe(true);
  });
});

describe("packagingOnlyShrinks (packaging while takeaway is switched off)", () => {
  const on = [{ id: "box", count: 2 }, { id: "cup", count: 1 }];
  it("allows taking all packaging off, and keeping or reducing a line", () => {
    expect(packagingOnlyShrinks(on, [])).toBe(true);
    expect(packagingOnlyShrinks(on, [{ optionId: "box", quantity: 2 }])).toBe(true);
    expect(packagingOnlyShrinks(on, [{ optionId: "box", quantity: 1 }, { optionId: "cup", quantity: 1 }])).toBe(true);
  });
  it("refuses a raised quantity or a line that is not on the bill", () => {
    expect(packagingOnlyShrinks(on, [{ optionId: "box", quantity: 3 }])).toBe(false);
    expect(packagingOnlyShrinks(on, [{ optionId: "bag", quantity: 1 }])).toBe(false);
    expect(packagingOnlyShrinks([], [{ optionId: "box", quantity: 1 }])).toBe(false);
  });
  it("adds up entries for the same option before comparing, as saving does", () => {
    expect(packagingOnlyShrinks(on, [{ optionId: "box", quantity: 2 }, { optionId: "box", quantity: 2 }])).toBe(false);
    expect(packagingOnlyShrinks(on, [{ optionId: "box", quantity: 1 }, { optionId: "box", quantity: 1 }])).toBe(true);
  });
});
