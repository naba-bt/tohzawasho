import { describe, expect, it, vi } from "vitest";

// The rules of the order service that need no database: notes, the request hash, who may move a line
// to which status, which line a status change means, and how an edit of the staff order screen turns
// into changes to the rows. (Locking, idempotency and the conversion of old orders are tested against
// a real database in order-lines-db.test.ts.)

vi.mock("@/lib/db", () => ({
  pool: { query: vi.fn() },
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}));

import {
  checkStatusChange,
  cleanNote,
  findLine,
  hashPlacement,
  lineKey,
  planLineEdit,
  type LineRow,
  type LineSnapshot,
  type NewLine,
} from "@/lib/orders/service";

const line = (over: Partial<LineRow> & { id: string }): LineRow => ({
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

describe("cleanNote", () => {
  it("accepts no note, trims, and treats blank as none", () => {
    expect(cleanNote(undefined)).toEqual({ ok: true, note: null });
    expect(cleanNote(null)).toEqual({ ok: true, note: null });
    expect(cleanNote("   ")).toEqual({ ok: true, note: null });
    expect(cleanNote("  no chilli ")).toEqual({ ok: true, note: "no chilli" });
  });

  it("removes control characters so a note cannot carry hidden text", () => {
    expect(cleanNote("no\u0000 chilli\u0007\n")).toEqual({ ok: true, note: "no  chilli" });
  });

  it("keeps markup as plain text (it is only ever rendered as text)", () => {
    expect(cleanNote("<b>hot</b>")).toEqual({ ok: true, note: "<b>hot</b>" });
  });

  it("allows 200 characters and refuses 201", () => {
    expect(cleanNote("a".repeat(200)).ok).toBe(true);
    expect(cleanNote("a".repeat(201))).toEqual({
      ok: false,
      error: "A note can be at most 200 characters",
    });
  });
});

describe("hashPlacement", () => {
  const lines: NewLine[] = [
    { ...snap("momo", "momo-r", 100), quantity: 2 },
    { ...snap("tea", "tea-r", 50), quantity: 1, note: "hot" },
  ];

  it("is the same for the same order and different when anything in it changes", () => {
    const base = hashPlacement({ tableId: "t1", specialNote: null, lines });
    expect(hashPlacement({ tableId: "t1", specialNote: null, lines: [...lines] })).toBe(base);
    expect(hashPlacement({ tableId: "t2", specialNote: null, lines })).not.toBe(base);
    expect(hashPlacement({ tableId: "t1", specialNote: "no chilli", lines })).not.toBe(base);
    expect(
      hashPlacement({ tableId: "t1", specialNote: null, lines: [{ ...lines[0], quantity: 3 }, lines[1]] }),
    ).not.toBe(base);
    expect(
      hashPlacement({ tableId: "t1", specialNote: null, lines: [lines[0], { ...lines[1], note: "cold" }] }),
    ).not.toBe(base);
  });

  it("ignores prices, which come from the menu and not from the caller", () => {
    const repriced = lines.map((l) => ({ ...l, unit_price: l.unit_price + 1 }));
    expect(hashPlacement({ tableId: "t1", specialNote: null, lines: repriced })).toBe(
      hashPlacement({ tableId: "t1", specialNote: null, lines }),
    );
  });
});

describe("checkStatusChange", () => {
  it("lets the kitchen set preparing and ready only", () => {
    expect(checkStatusChange("kitchen", "pending", "preparing")).toBeNull();
    expect(checkStatusChange("kitchen", "preparing", "ready")).toBeNull();
    expect(checkStatusChange("kitchen", "ready", "served")).toMatch(/only set items to preparing or ready/);
  });

  it("lets a waiter serve only a ready line", () => {
    expect(checkStatusChange("waiter", "ready", "served")).toBeNull();
    expect(checkStatusChange("waiter", "preparing", "served")).toMatch(/marked ready by the kitchen/);
    expect(checkStatusChange("waiter", "ready", "preparing")).toMatch(/only mark items as served/);
  });

  it("puts no limit on the owner", () => {
    expect(checkStatusChange("restaurant-owner", "pending", "served")).toBeNull();
  });
});

describe("findLine", () => {
  const lines = [
    line({ id: "a", status: "preparing" }),
    line({ id: "b", legacy_line_id: "line-123-abc", status: "pending" }),
    line({ id: "c", menu_item_id: "tea", size_id: "tea-r", status: "ready" }),
  ];
  const target = { menuItemId: "momo", sizeId: "momo-r" };

  it("finds a line by its id, or by the id it had before it became a row", () => {
    expect(findLine(lines, { ...target, lineId: "a", status: "ready" })?.id).toBe("a");
    expect(findLine(lines, { ...target, lineId: "line-123-abc", status: "preparing" })?.id).toBe("b");
  });

  it("falls back to the dish and size in the status just before the requested one", () => {
    expect(findLine(lines, { ...target, lineId: "gone", status: "ready" })?.id).toBe("a");
    expect(findLine(lines, { ...target, status: "preparing" })?.id).toBe("b");
  });

  it("falls back to any line of the dish and size, and gives up when there is none", () => {
    expect(findLine(lines, { ...target, status: "served" })?.id).toBe("a");
    expect(findLine(lines, { menuItemId: "none", sizeId: "none", status: "served" })).toBeNull();
  });
});

describe("planLineEdit", () => {
  const fresh = new Map<string, LineSnapshot>([
    [lineKey("momo", "momo-r"), snap("momo", "momo-r", 120, "Momo")],
    [lineKey("tea", "tea-r"), snap("tea", "tea-r", 50, "Suja")],
  ]);
  const want = (menu_item_id: string, size_id: string, quantity: number) => ({
    menu_item_id,
    size_id,
    quantity,
  });

  it("adds a dish that is not on the order as a new line at the current price", () => {
    const result = planLineEdit([line({ id: "a" })], [want("momo", "momo-r", 1), want("tea", "tea-r", 2)], fresh);

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.plan.inserts).toEqual([{ ...snap("tea", "tea-r", 50, "Suja"), quantity: 2 }]);
    // The momo line stays, and takes the current price.
    expect(result.plan.updates).toEqual([
      { id: "a", quantity: 1, ...snap("momo", "momo-r", 120, "Momo") },
    ]);
    expect(result.plan.cancelIds).toEqual([]);
  });

  it("removes pending lines that are no longer asked for", () => {
    const result = planLineEdit(
      [line({ id: "a" }), line({ id: "b", menu_item_id: "tea", size_id: "tea-r" })],
      [want("momo", "momo-r", 1)],
      fresh,
    );

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.plan.cancelIds).toEqual(["b"]);
  });

  it("keeps pending lines of the same dish apart, so each keeps its own note", () => {
    const current = [
      line({ id: "a", quantity: 1, note: "no onions", unit_price: 120, item_name: "Momo" }),
      line({ id: "b", quantity: 1, note: "no chilli", unit_price: 120, item_name: "Momo" }),
    ];

    // Same total quantity: nothing changes, both notes stay.
    const same = planLineEdit(current, [want("momo", "momo-r", 2)], fresh);
    expect(same).toMatchObject({ ok: true });
    if (!same.ok) return;
    expect(same.plan).toEqual({ cancelIds: [], updates: [], inserts: [] });

    // One portion fewer: the newest line gives it up; the older note survives.
    const fewer = planLineEdit(current, [want("momo", "momo-r", 1)], fresh);
    expect(fewer).toMatchObject({ ok: true });
    if (!fewer.ok) return;
    expect(fewer.plan.cancelIds).toEqual(["b"]);
    expect(fewer.plan.updates).toEqual([]);

    // One more: the newest line has a note, so the extra goes on a new line without one.
    const more = planLineEdit(current, [want("momo", "momo-r", 3)], fresh);
    expect(more).toMatchObject({ ok: true });
    if (!more.ok) return;
    expect(more.plan.updates).toEqual([]);
    expect(more.plan.inserts.map((l) => [l.quantity, l.note ?? null])).toEqual([[1, null]]);
  });

  it("adds the extra to the newest pending line when that line has no note", () => {
    const result = planLineEdit(
      [line({ id: "a", quantity: 1, note: "no onions", unit_price: 120, item_name: "Momo" }), line({ id: "b", quantity: 1, unit_price: 120, item_name: "Momo" })],
      [want("momo", "momo-r", 4)],
      fresh,
    );

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.plan.updates.map((u) => [u.id, u.quantity])).toEqual([["b", 3]]);
    expect(result.plan.inserts).toEqual([]);
  });

  it("reduces across lines from the newest, cancelling a line that reaches zero", () => {
    const result = planLineEdit(
      [line({ id: "a", quantity: 2, unit_price: 120, item_name: "Momo" }), line({ id: "b", quantity: 2, unit_price: 120, item_name: "Momo" })],
      [want("momo", "momo-r", 1)],
      fresh,
    );

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.plan.cancelIds).toEqual(["b"]);
    expect(result.plan.updates.map((u) => [u.id, u.quantity])).toEqual([["a", 1]]);
  });

  it("never shrinks or removes a line that is already preparing, ready or served", () => {
    const current = [line({ id: "a", quantity: 2, status: "preparing" })];

    const refused = planLineEdit(current, [want("momo", "momo-r", 1)], fresh);
    expect(refused).toEqual({
      ok: false,
      error: "Cannot remove items that are already preparing, ready, or served.",
    });
    expect(planLineEdit(current, [], fresh).ok).toBe(false);

    // Asking for more adds only the difference as new pending work.
    const more = planLineEdit(current, [want("momo", "momo-r", 3)], fresh);
    expect(more).toMatchObject({ ok: true });
    if (!more.ok) return;
    expect(more.plan.inserts.map((l) => l.quantity)).toEqual([1]);
  });

  it("keeps a pending line when the dish has since left the menu, using the line's own snapshot", () => {
    const result = planLineEdit(
      [line({ id: "a", menu_item_id: "gone", size_id: "gone-r", unit_price: 70 })],
      [want("gone", "gone-r", 2)],
      new Map(),
    );

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.plan.updates[0]).toMatchObject({ id: "a", quantity: 2, unit_price: 70 });
  });

  it("refuses a new dish it has no snapshot for", () => {
    expect(planLineEdit([], [want("ghost", "ghost-r", 1)], new Map())).toEqual({
      ok: false,
      error: "One or more selected items are no longer available.",
    });
  });
});
