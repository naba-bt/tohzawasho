import { describe, expect, it } from "vitest";
import type { Order, OrderItemDetail, TableWithOrder } from "@/lib/types/order";
import {
  applyOrderChange,
  billClock,
  billName,
  billTitle,
  billsOf,
  byBillAge,
  findBill,
  mergeRefresh,
  sortTables,
  tableCards,
  withBills,
} from "@/lib/utils/table-bills";

// Two groups' bills at one table (plan next-party 3.4 and 6.2, PR 4): the Orders screen keeps a list of bills per table,
// and a live update changes the bill it names, never "the table's order".

// 3:30 pm and 4:30 pm in Bhutan (UTC+6)
const FIRST = "2026-12-04T09:30:00.000Z";
const SECOND = "2026-12-04T10:30:00.000Z";

const item = (status: OrderItemDetail["status"], over: Partial<OrderItemDetail> = {}): OrderItemDetail => ({
  menu_item_id: "ema",
  size_id: "reg",
  item_name: "Ema Datshi",
  size_name: "Regular",
  unit_price: 100,
  quantity: 1,
  subtotal: 100,
  status,
  ...over,
});

const bill = (id: string, tableId: string, over: Partial<Order> = {}): Order => ({
  id,
  business_id: "b1",
  table_id: tableId,
  items: [item("pending")],
  subtotal: 100,
  gst_rate: 0,
  service_charge_rate: 0,
  total: 100,
  payment_status: "pending",
  created_at: "2026-12-04T03:30:00",
  updated_at: "2026-12-04T03:30:00",
  since: null,
  ...over,
});

const table = (id: string, number: string, bills: Order[] = []): TableWithOrder =>
  withBills({ id, business_id: "b1", table_number: number, is_active: true, created_at: "", updated_at: "" }, bills);

describe("bills of a table", () => {
  it("reads the list, or the one bill of a table made by an older build of the screen", () => {
    const a = bill("a", "t1");
    expect(billsOf(table("t1", "1", [a])).map((b) => b.id)).toEqual(["a"]);
    expect(billsOf({ id: "t1", business_id: "b1", table_number: "1", is_active: true, created_at: "", updated_at: "", active_order: a }).map((b) => b.id)).toEqual(["a"]);
    expect(billsOf(table("t1", "1"))).toEqual([]);
  });

  it("keeps the bills oldest first, and `active_order` is the oldest", () => {
    const t = table("t1", "1", [bill("late", "t1", { since: SECOND }), bill("early", "t1", { since: FIRST })]);
    expect(t.active_orders?.map((b) => b.id)).toEqual(["early", "late"]);
    expect(t.active_order?.id).toBe("early");
    expect(withBills(t, []).active_order).toBeNull();
  });

  it("puts a bill with no dish yet after those with one, and falls back to its creation", () => {
    expect(byBillAge(bill("a", "t1", { since: FIRST }), bill("b", "t1", { since: null }))).toBeLessThan(0);
    expect(byBillAge(bill("a", "t1", { since: null, created_at: "2026-12-04T03:00:00" }), bill("b", "t1", { since: null, created_at: "2026-12-04T04:00:00" }))).toBeLessThan(0);
  });
});

describe("the card of each bill", () => {
  it("an empty table is one card of its own, a table with two bills is two cards, oldest first", () => {
    const tables = [
      table("t1", "1", [bill("b", "t1", { since: SECOND }), bill("a", "t1", { since: FIRST })]),
      table("t2", "2"),
    ];
    expect(tableCards(tables).map((c) => [c.key, c.table.id, c.bill?.id ?? null])).toEqual([
      ["a", "t1", "a"],
      ["b", "t1", "b"],
      ["t2", "t2", null],
    ]);
  });

  it("is labelled with the bill's start time in Bhutan time, on one bill or two", () => {
    expect(billClock(FIRST)).toBe("3:30 pm");
    expect(billClock(SECOND)).toBe("4:30 pm");
    expect(billClock("2026-12-04T06:05:00.000Z")).toBe("12:05 pm");
    expect(billClock(null)).toBeNull();
    expect(billClock("not a time")).toBeNull();
    expect(billName("1", FIRST)).toBe("1 · 3:30 pm");
    expect(billTitle("1", FIRST)).toBe("Table 1 · 3:30 pm");
    expect(billTitle("1", null)).toBe("Table 1");
  });
});

describe("a live change updates the bill it names", () => {
  it("adds the first bill of an empty table", () => {
    const next = applyOrderChange([table("t1", "1")], bill("a", "t1", { since: FIRST }));
    expect(billsOf(next[0]).map((b) => b.id)).toEqual(["a"]);
    expect(next[0].active_order?.id).toBe("a");
  });

  it("adds a second bill beside the first and leaves the first as it was", () => {
    const a = bill("a", "t1", { since: FIRST, total: 230 });
    const next = applyOrderChange([table("t1", "1", [a])], bill("b", "t1", { since: SECOND, total: 345 }));
    expect(billsOf(next[0]).map((b) => [b.id, b.total])).toEqual([["a", 230], ["b", 345]]);
    expect(billsOf(next[0])[0]).toBe(a);
  });

  it("updates one bill in place and never touches the other bill at the table", () => {
    const a = bill("a", "t1", { since: FIRST });
    const b = bill("b", "t1", { since: SECOND });
    const next = applyOrderChange([table("t1", "1", [a, b])], { ...b, items: [item("ready")], total: 200 });
    expect(billsOf(next[0]).map((x) => [x.id, x.total])).toEqual([["a", 100], ["b", 200]]);
    expect(billsOf(next[0])[0]).toBe(a);
  });

  it("keeps the bill's start time when the change carries none", () => {
    const a = bill("a", "t1", { since: FIRST });
    const next = applyOrderChange([table("t1", "1", [a])], { ...a, since: undefined, total: 150 });
    expect(billsOf(next[0])[0].since).toBe(FIRST);
    expect(billsOf(next[0])[0].total).toBe(150);
  });

  it("takes a new start time when the change carries one", () => {
    const a = bill("a", "t1", { since: null });
    const next = applyOrderChange([table("t1", "1", [a])], { ...a, since: FIRST });
    expect(billsOf(next[0])[0].since).toBe(FIRST);
  });

  it("drops a paid or written-off bill and keeps the other: the table is not empty", () => {
    const a = bill("a", "t1", { since: FIRST });
    const b = bill("b", "t1", { since: SECOND });
    for (const status of ["completed", "written_off"] as const) {
      const next = applyOrderChange([table("t1", "1", [a, b])], { ...a, payment_status: status });
      expect(billsOf(next[0]).map((x) => x.id)).toEqual(["b"]);
      expect(next[0].active_order?.id).toBe("b");
    }
  });

  it("an only bill that is paid leaves the table empty", () => {
    const a = bill("a", "t1", { since: FIRST });
    const next = applyOrderChange([table("t1", "1", [a])], { ...a, payment_status: "completed" });
    expect(billsOf(next[0])).toEqual([]);
    expect(next[0].active_order).toBeNull();
  });

  it("moves a bill to another table, and the old table keeps its other bill", () => {
    const a = bill("a", "t1", { since: FIRST });
    const b = bill("b", "t1", { since: SECOND });
    const next = applyOrderChange([table("t1", "1", [a, b]), table("t2", "2")], { ...a, table_id: "t2" });
    expect(billsOf(next[0]).map((x) => x.id)).toEqual(["b"]);
    expect(billsOf(next[1]).map((x) => x.id)).toEqual(["a"]);
  });

  it("ignores a closed bill that is not on any table", () => {
    const tables = [table("t1", "1", [bill("a", "t1")])];
    const next = applyOrderChange(tables, bill("zzz", "t1", { payment_status: "completed" }));
    expect(billsOf(next[0]).map((x) => x.id)).toEqual(["a"]);
  });

  it("finds a bill by its id, wherever it is", () => {
    const tables = [table("t1", "1", [bill("a", "t1")]), table("t2", "2", [bill("b", "t2")])];
    expect(findBill(tables, "b")?.table.id).toBe("t2");
    expect(findBill(tables, "nope")).toBeNull();
  });
});

describe("the order of the tables", () => {
  it("puts occupied tables first, a table with something ready before one with nothing started, and empty tables by number", () => {
    const tables = sortTables([
      table("t10", "10"),
      table("t2", "2"),
      table("t3", "3", [bill("a", "t3", { items: [item("preparing")], since: FIRST })]),
      table("t4", "4", [bill("b", "t4", { items: [item("ready")], since: SECOND })]),
    ]);
    expect(tables.map((t) => t.table_number)).toEqual(["4", "3", "2", "10"]);
  });

  it("ranks a table with two bills by its most urgent one", () => {
    const tables = sortTables([
      table("t3", "3", [bill("a", "t3", { items: [item("preparing")], since: FIRST })]),
      table("t4", "4", [
        bill("b", "t4", { items: [item("preparing")], since: FIRST }),
        bill("c", "t4", { items: [item("ready")], since: SECOND }),
      ]),
    ]);
    expect(tables.map((t) => t.table_number)).toEqual(["4", "3"]);
  });
});

describe("merging a refresh into what the screen shows", () => {
  const OLD = "2026-12-04T03:30:00";
  const NEW = "2026-12-04T03:31:00";
  const NOW = 1_000_000;

  it("keeps a bill at the table it was moved to live, when a stale refresh still lists it at the old one", () => {
    // Live: bill b moved from T1 to T2. The refresh was cached before the move.
    const current = [table("t1", "1"), table("t2", "2", [bill("b", "t2", { updated_at: NEW })])];
    const fetched = [table("t1", "1", [bill("b", "t1", { updated_at: OLD })]), table("t2", "2")];
    const merged = mergeRefresh(current, fetched, new Map([["b", NOW - 1000]]), NOW);
    expect(billsOf(merged[0])).toEqual([]);
    expect(billsOf(merged[1]).map((b) => [b.id, b.table_id])).toEqual([["b", "t2"]]);
  });

  it("takes a move the refresh knows about and this screen does not", () => {
    const current = [table("t1", "1", [bill("b", "t1", { updated_at: OLD })]), table("t2", "2")];
    const fetched = [table("t1", "1"), table("t2", "2", [bill("b", "t2", { updated_at: NEW })])];
    const merged = mergeRefresh(current, fetched, new Map(), NOW);
    expect(billsOf(merged[0])).toEqual([]);
    expect(billsOf(merged[1]).map((b) => b.id)).toEqual(["b"]);
  });

  it("keeps a bill heard live in the last 30 seconds that the refresh does not have yet, and drops an older one", () => {
    const current = [table("t1", "1", [bill("fresh", "t1"), bill("gone", "t1")])];
    const fetched = [table("t1", "1")];
    const heard = new Map([["fresh", NOW - 5_000], ["gone", NOW - 60_000]]);
    expect(billsOf(mergeRefresh(current, fetched, heard, NOW)[0]).map((b) => b.id)).toEqual(["fresh"]);
  });

  it("drops a bill missing from the refresh that this device never heard about live, whatever its updated_at", () => {
    const current = [table("t1", "1", [bill("paid", "t1", { updated_at: new Date(NOW + 3_600_000).toISOString() })])];
    expect(billsOf(mergeRefresh(current, [table("t1", "1")], new Map(), NOW)[0])).toEqual([]);
  });

  it("returns the refreshed table itself when nothing changes", () => {
    const fetched = [table("t1", "1", [bill("a", "t1")])];
    expect(mergeRefresh(fetched, fetched, new Map(), NOW)[0]).toBe(fetched[0]);
  });
});
