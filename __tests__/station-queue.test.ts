import { describe, expect, it } from "vitest";
import {
  ageText,
  dishName,
  movesOf,
  newQueue,
  preparingQueue,
  readyQueue,
  splitBulk,
  tableLabel,
  type QueueLine,
} from "@/lib/utils/station-queue";

const MIN = 60_000;
const NOW = Date.parse("2026-11-21T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

let seq = 0;
const line = (over: Partial<QueueLine>): QueueLine => ({
  id: `l${++seq}`,
  order_id: "o1",
  table_number: "T1",
  special_note: null,
  menu_item_id: "momo",
  size_id: "reg",
  item_name: "Pork Momo",
  size_name: "Regular",
  quantity: 1,
  note: null,
  status: "pending",
  batch_id: "b1",
  placed_at: ago(0),
  ready_at: null,
  ...over,
});

describe("the New column (first come first served, by dish)", () => {
  it("is a row per dish, oldest first, not a card per table", () => {
    const items = newQueue([
      line({ order_id: "o2", table_number: "T2", menu_item_id: "ema", item_name: "Ema Datshi", placed_at: ago(1 * MIN), batch_id: null }),
      line({ order_id: "o1", table_number: "T1", placed_at: ago(5 * MIN), batch_id: null }),
      line({ order_id: "o1", table_number: "T1", menu_item_id: "suja", item_name: "Suja", placed_at: ago(3 * MIN), batch_id: null }),
    ]);
    expect(items.map((i) => (i.kind === "row" ? [i.row.table_number, i.row.first.item_name] : ["bulk"]))).toEqual([
      ["T1", "Pork Momo"],
      ["T1", "Suja"],
      ["T2", "Ema Datshi"],
    ]);
  });

  it("puts a table's later round behind tables that ordered before it", () => {
    const items = newQueue([
      line({ order_id: "o1", table_number: "T1", placed_at: ago(10 * MIN), batch_id: null }),
      line({ order_id: "o2", table_number: "T2", menu_item_id: "ema", item_name: "Ema Datshi", placed_at: ago(6 * MIN), batch_id: null }),
      line({ order_id: "o1", table_number: "T1", menu_item_id: "suja", item_name: "Suja", placed_at: ago(2 * MIN), batch_id: null }),
    ]);
    expect(items.map((i) => (i.kind === "row" ? i.row.first.item_name : "bulk"))).toEqual(["Pork Momo", "Ema Datshi", "Suja"]);
  });

  it("merges the same dish of one table into one row with a count", () => {
    const items = newQueue([line({ quantity: 2 }), line({ quantity: 1 })]);
    expect(items).toHaveLength(1);
    expect(items[0].kind === "row" && items[0].row.quantity).toBe(3);
  });

  it("does not show started lines, and never mixes a started line into a waiting row", () => {
    const items = newQueue([line({ status: "preparing" }), line({ status: "pending", menu_item_id: "ema", item_name: "Ema Datshi" })]);
    expect(items).toHaveLength(1);
    expect(items[0].kind === "row" && items[0].row.first.item_name).toBe("Ema Datshi");
  });
});

describe("bulk groups", () => {
  const two = [
    line({ order_id: "o1", table_number: "T1", quantity: 2, placed_at: ago(4 * MIN) }),
    line({ order_id: "o2", table_number: "T2", quantity: 3, placed_at: ago(1 * MIN) }),
  ];

  it("the same dish, size and note from 2 or more tables in one window is one group with the tables behind the number", () => {
    const items = newQueue(two);
    expect(items).toHaveLength(1);
    const item = items[0];
    expect(item.kind).toBe("bulk");
    if (item.kind !== "bulk") return;
    expect(item.group.quantity).toBe(5);
    expect(item.group.tables).toEqual([{ table_number: "T1", quantity: 2 }, { table_number: "T2", quantity: 3 }]);
    expect(item.group.since).toBe(ago(4 * MIN)); // as old as its oldest line
  });

  it("is not bulk for one table, however many portions", () => {
    expect(newQueue([line({ quantity: 9 })])[0].kind).toBe("row");
  });

  it("is not bulk across windows, or with the window off", () => {
    expect(newQueue([two[0], { ...two[1], batch_id: "b2" }]).map((i) => i.kind)).toEqual(["row", "row"]);
    expect(newQueue(two.map((l) => ({ ...l, batch_id: null }))).map((i) => i.kind)).toEqual(["row", "row"]);
  });

  it("keeps a different size or note as its own dish", () => {
    const items = newQueue([...two, line({ order_id: "o3", table_number: "T3", note: "no onions" }), line({ order_id: "o4", table_number: "T4", size_id: "large", size_name: "Large" })]);
    expect(items.filter((i) => i.kind === "bulk")).toHaveLength(1);
    expect(items.filter((i) => i.kind === "row")).toHaveLength(2);
  });

  it("leaves a table's other dishes as rows, in order with the bulk group", () => {
    const items = newQueue([...two, line({ order_id: "o1", table_number: "T1", menu_item_id: "ema", item_name: "Ema Datshi", placed_at: ago(3 * MIN) })]);
    expect(items.map((i) => i.kind)).toEqual(["bulk", "row"]);
  });

  it("a press on a group moves exactly its lines, per order", () => {
    const item = newQueue(two)[0];
    expect(item.kind === "bulk" && movesOf(item.group.lines)).toEqual([
      { orderId: "o1", lineIds: [two[0].id] },
      { orderId: "o2", lineIds: [two[1].id] },
    ]);
  });

  it("splitBulk keeps the lines of a bulk group out of the singles", () => {
    const { bulk, single } = splitBulk([...two, line({ order_id: "o9", table_number: "T9", menu_item_id: "ema", item_name: "Ema Datshi" })]);
    expect(bulk).toHaveLength(1);
    expect(single.map((l) => l.item_name)).toEqual(["Ema Datshi"]);
  });
});

describe("the Preparing column", () => {
  it("shows a bulk group once, for one Ready, and the rest by table with a Ready per dish", () => {
    const { bulk, tables } = preparingQueue([
      line({ status: "preparing", order_id: "o1", table_number: "T1", quantity: 2 }),
      line({ status: "preparing", order_id: "o2", table_number: "T2", quantity: 3 }),
      line({ status: "preparing", order_id: "o1", table_number: "T1", menu_item_id: "ema", item_name: "Ema Datshi" }),
      line({ status: "preparing", order_id: "o3", table_number: "T3", menu_item_id: "ema", item_name: "Ema Datshi", batch_id: "b2" }),
    ]);
    expect(bulk).toHaveLength(1);
    expect(bulk[0].quantity).toBe(5);
    expect(tables.map((t) => [t.table_number, t.rows.map((r) => r.first.item_name)])).toEqual([
      ["T1", ["Ema Datshi"]],
      ["T3", ["Ema Datshi"]],
    ]);
  });

  it("holds only started lines", () => {
    const { bulk, tables } = preparingQueue([line({ status: "pending" }), line({ status: "ready", ready_at: ago(MIN) })]);
    expect(bulk).toEqual([]);
    expect(tables).toEqual([]);
  });
});

describe("the Ready column", () => {
  it("is a card per table, the table that has waited longest first", () => {
    const cards = readyQueue([
      line({ status: "ready", order_id: "o2", table_number: "T2", ready_at: ago(2 * MIN) }),
      line({ status: "ready", order_id: "o1", table_number: "T1", ready_at: ago(9 * MIN) }),
      line({ status: "ready", order_id: "o1", table_number: "T1", menu_item_id: "ema", item_name: "Ema Datshi", ready_at: ago(1 * MIN) }),
    ]);
    expect(cards.map((c) => [c.table_number, c.rows.length])).toEqual([["T1", 2], ["T2", 1]]);
    expect(ageText("ready", cards[0].since, NOW)).toBe("Ready 9 min ago");
  });
});

describe("words", () => {
  it("ages", () => {
    expect(ageText("pending", ago(12 * MIN), NOW)).toBe("Waiting 12 min");
    expect(ageText("preparing", ago(10_000), NOW)).toBe("Waiting just now");
  });

  it("names tables and dishes the way the screens do", () => {
    expect(tableLabel("4")).toBe("T4");
    expect(tableLabel("T4")).toBe("T4");
    expect(tableLabel("t4")).toBe("T4");
    expect(tableLabel("Garden 3")).toBe("Garden 3");
    expect(dishName({ item_name: "Pork Momo", size_name: "Regular" })).toBe("Pork Momo");
    expect(dishName({ item_name: "Pork Momo", size_name: "Large" })).toBe("Pork Momo (Large)");
  });
});
