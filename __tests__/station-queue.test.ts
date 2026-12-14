import { describe, expect, it } from "vitest";
import {
  ageText,
  dishName,
  movesOf,
  newQueue,
  preparingQueue,
  preparingItems,
  readyQueue,
  splitBulk,
  billLabel,
  billSince,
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
  kind: "table",
  table_number: "T1",
  bill_since: null,
  special_note: null,
  menu_item_id: "momo",
  size_id: "reg",
  item_name: "Pork Momo",
  size_name: "Regular",
  quantity: 1,
  note: null,
  status: "pending",
  preparing_started_at: null,
  preparation_group_id: null,
  placed_at: ago(0),
  ready_at: null,
  ...over,
});

describe("the New column (first come first served, by dish)", () => {
  it("is a row per dish, oldest first, not a card per table", () => {
    const items = newQueue([
      line({ order_id: "o2", table_number: "T2", menu_item_id: "ema", item_name: "Ema Datshi", placed_at: ago(1 * MIN) }),
      line({ order_id: "o1", table_number: "T1", placed_at: ago(5 * MIN) }),
      line({ order_id: "o1", table_number: "T1", menu_item_id: "suja", item_name: "Suja", placed_at: ago(3 * MIN) }),
    ]);
    expect(items.map((i) => (i.kind === "row" ? [i.row.table_number, i.row.first.item_name] : ["bulk"]))).toEqual([
      ["T1", "Pork Momo"],
      ["T1", "Suja"],
      ["T2", "Ema Datshi"],
    ]);
  });

  it("puts a table's later round behind tables that ordered before it", () => {
    const items = newQueue([
      line({ order_id: "o1", table_number: "T1", placed_at: ago(10 * MIN) }),
      line({ order_id: "o2", table_number: "T2", menu_item_id: "ema", item_name: "Ema Datshi", placed_at: ago(6 * MIN) }),
      line({ order_id: "o1", table_number: "T1", menu_item_id: "suja", item_name: "Suja", placed_at: ago(2 * MIN) }),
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
    expect(item.group.tables).toEqual([
      { order_id: "o1", table_number: "T1", bill_since: null, quantity: 2, go: 0, notes: [] },
      { order_id: "o2", table_number: "T2", bill_since: null, quantity: 3, go: 0, notes: [] },
    ]);
    expect(item.group.go).toBe(0);
    expect(item.group.since).toBe(ago(4 * MIN)); // as old as its oldest line
  });

  it("makes a dish to go and the same dish eaten here one batch, and counts the portions to go", () => {
    const items = newQueue([
      line({ order_id: "o1", table_number: "T1", quantity: 2, to_go: true, placed_at: ago(4 * MIN) }),
      line({ order_id: "o2", table_number: "T2", quantity: 1, placed_at: ago(3 * MIN) }),
      line({ order_id: "o3", table_number: "T3", quantity: 1, to_go: true, placed_at: ago(2 * MIN) }),
    ]);
    expect(items).toHaveLength(1);
    const item = items[0];
    if (item.kind !== "bulk") throw new Error("expected one bulk group");
    expect(item.group.quantity).toBe(4);
    expect(item.group.go).toBe(3);
    expect(item.group.tables.map((t) => [t.table_number, t.quantity, t.go])).toEqual([
      ["T1", 2, 2],
      ["T2", 1, 0],
      ["T3", 1, 1],
    ]);
    // one Start moves every line of the batch, to go or not
    expect(movesOf(item.group.lines).flatMap((m) => m.lineIds)).toHaveLength(3);
  });

  it("keeps a table's own dish to go and dish eaten here as two rows once they are on its card", () => {
    const started = (over: Partial<QueueLine>) => line({ status: "ready", ready_at: ago(MIN), ...over });
    const cards = readyQueue([started({ quantity: 1 }), started({ quantity: 2, to_go: true })]);
    expect(cards).toHaveLength(1);
    expect(cards[0].rows.map((r) => [r.quantity, !!r.first.to_go])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  it("is not bulk for one table, however many portions", () => {
    expect(newQueue([line({ quantity: 9 })])[0].kind).toBe("row");
  });

  it("is bulk however far apart the orders came, as long as the dish is still waiting", () => {
    const early = line({ order_id: "o1", table_number: "T1", quantity: 2, placed_at: ago(90 * MIN) });
    const late = line({ order_id: "o2", table_number: "T2", quantity: 3, placed_at: ago(1 * MIN) });
    const items = newQueue([early, late]);
    expect(items).toHaveLength(1);
    const item = items[0];
    expect(item.kind === "bulk" && item.group.quantity).toBe(5);
    expect(item.kind === "bulk" && item.group.since).toBe(ago(90 * MIN)); // waits as long as its oldest order
  });

  it("takes a dish that was started out of the group, since it is no longer waiting", () => {
    const items = newQueue([...two, line({ order_id: "o3", table_number: "T3", status: "preparing", placed_at: ago(30 * MIN) })]);
    expect(items.map((i) => i.kind === "bulk" && i.group.quantity)).toEqual([5]);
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
  const started = (over: Partial<QueueLine>, at: number) => line({ status: "preparing", preparing_started_at: ago(at), ...over });

  it("shows dishes started in the same press as one group, for one Ready, and the rest by table with a Ready per dish", () => {
    const { bulk, tables } = preparingQueue([
      started({ order_id: "o1", table_number: "T1", quantity: 2 }, 3 * MIN),
      started({ order_id: "o2", table_number: "T2", quantity: 3 }, 3 * MIN - 40),
      started({ order_id: "o1", table_number: "T1", menu_item_id: "ema", item_name: "Ema Datshi" }, 3 * MIN),
      started({ order_id: "o3", table_number: "T3", menu_item_id: "ema", item_name: "Ema Datshi" }, 10 * MIN),
    ]);
    expect(bulk).toHaveLength(1);
    expect(bulk[0].quantity).toBe(5);
    // the two Ema Datshi were started in different presses, so each stays on its own table's card
    expect(tables.map((t) => [t.table_number, t.rows.map((r) => r.first.item_name)])).toEqual([
      ["T3", ["Ema Datshi"]],
      ["T1", ["Ema Datshi"]],
    ]);
  });

  it("keeps two presses of the same dish apart, so one Ready never covers what was started later", () => {
    const { bulk } = preparingQueue([
      started({ order_id: "o1", table_number: "T1", quantity: 2 }, 15 * MIN),
      started({ order_id: "o2", table_number: "T2", quantity: 3 }, 15 * MIN - 50),
      started({ order_id: "o3", table_number: "T3", quantity: 1 }, 2 * MIN),
      started({ order_id: "o4", table_number: "T4", quantity: 1 }, 2 * MIN - 30),
    ]);
    expect(bulk.map((g) => g.quantity).sort()).toEqual([2, 5]);
  });

  it("holds only started lines", () => {
    const { bulk, tables } = preparingQueue([line({ status: "pending" }), line({ status: "ready", ready_at: ago(MIN) })]);
    expect(bulk).toEqual([]);
    expect(tables).toEqual([]);
  });
});

describe("the Preparing column, by dish (2026-12-12)", () => {
  it("shows started dishes by dish, not by table: a bulk press stays one group, other dishes are their own rows, oldest first", () => {
    const items = preparingItems([
      line({ status: "preparing", order_id: "o1", table_number: "T1", quantity: 2, preparation_group_id: "p1", placed_at: ago(9 * MIN) }),
      line({ status: "preparing", order_id: "o2", table_number: "T2", quantity: 3, preparation_group_id: "p1", placed_at: ago(8 * MIN) }),
      line({ status: "preparing", order_id: "o3", table_number: "T3", menu_item_id: "salad", item_name: "Garden Salad", preparation_group_id: "p2", placed_at: ago(6 * MIN) }),
      line({ status: "preparing", order_id: "o3", table_number: "T3", menu_item_id: "ema", item_name: "Ema Datshi", preparation_group_id: "p3", placed_at: ago(12 * MIN) }),
    ]);
    expect(items.map((i) => (i.kind === "bulk" ? `bulk ${i.group.quantity}` : `${i.row.table_number} ${i.row.first.item_name}`))).toEqual([
      "T3 Ema Datshi",
      "bulk 5",
      "T3 Garden Salad",
    ]);
  });
});

// #104 (F10): a Preparing group is the lines ONE Start press moved, named by the id the press stamped on them, not
// lines that happen to have been started a few seconds apart.
describe("the Preparing column, grouped by the press that started the lines", () => {
  const press = (id: string, at: number, over: Partial<QueueLine>) =>
    line({ status: "preparing", preparing_started_at: ago(at), preparation_group_id: id, ...over });
  const dishOf = (g: { lines: QueueLine[] }) => g.lines.map((l) => l.order_id).sort();

  it("keeps separate presses apart even when each came within 5 seconds of the one before (0, 4 and 8 s)", () => {
    const { bulk, tables } = preparingQueue([
      press("p1", 8_000, { order_id: "o1", table_number: "T1" }),
      press("p2", 4_000, { order_id: "o2", table_number: "T2" }),
      press("p3", 0, { order_id: "o3", table_number: "T3" }),
    ]);
    expect(bulk).toEqual([]); // three presses of one table each: nothing was started together
    expect(tables.map((t) => t.table_number).sort()).toEqual(["T1", "T2", "T3"]);
  });

  it("keeps two cooks who start the same dish within a second apart", () => {
    const { bulk } = preparingQueue([
      press("cook-a", 900, { order_id: "o1", table_number: "T1", quantity: 2 }),
      press("cook-a", 900, { order_id: "o2", table_number: "T2", quantity: 1 }),
      press("cook-b", 100, { order_id: "o3", table_number: "T3", quantity: 4 }),
      press("cook-b", 100, { order_id: "o4", table_number: "T4", quantity: 1 }),
    ]);
    expect(bulk.map(dishOf).sort()).toEqual([["o1", "o2"], ["o3", "o4"]]);
    expect(bulk.map((g) => g.quantity).sort()).toEqual([3, 5]);
  });

  it("keeps one press together however slowly it moved the tables (each table is its own transaction)", () => {
    const { bulk } = preparingQueue([
      press("slow", 90_000, { order_id: "o1", table_number: "T1" }),
      press("slow", 60_000, { order_id: "o2", table_number: "T2" }),
      press("slow", 20_000, { order_id: "o3", table_number: "T3" }),
    ]);
    expect(bulk).toHaveLength(1);
    expect(dishOf(bulk[0])).toEqual(["o1", "o2", "o3"]);
  });

  it("a dish that arrived and was started after the press is not part of it", () => {
    const { bulk, tables } = preparingQueue([
      press("first", 30_000, { order_id: "o1", table_number: "T1" }),
      press("first", 30_000, { order_id: "o2", table_number: "T2" }),
      press("later", 29_000, { order_id: "o3", table_number: "T3" }),
    ]);
    expect(bulk).toHaveLength(1);
    expect(dishOf(bulk[0])).toEqual(["o1", "o2"]);
    expect(tables.map((t) => t.table_number)).toEqual(["T3"]);
  });

  it("a Ready for a group names exactly the lines of that press", () => {
    const { bulk } = preparingQueue([
      press("a", 5_000, { order_id: "o1", table_number: "T1" }),
      press("a", 5_000, { order_id: "o2", table_number: "T2" }),
      press("b", 4_000, { order_id: "o3", table_number: "T3" }),
      press("b", 4_000, { order_id: "o4", table_number: "T4" }),
    ]);
    const first = bulk.find((g) => dishOf(g).includes("o1"))!;
    expect(movesOf(first.lines).map((m) => m.orderId)).toEqual(["o1", "o2"]);
  });

  it("does not merge a press into another press that only shares its dish, nor two dishes of one press", () => {
    const { bulk } = preparingQueue([
      press("a", 5_000, { order_id: "o1", table_number: "T1" }),
      press("a", 5_000, { order_id: "o2", table_number: "T2" }),
      press("a", 5_000, { order_id: "o1", table_number: "T1", menu_item_id: "ema", item_name: "Ema Datshi" }),
      press("a", 5_000, { order_id: "o2", table_number: "T2", menu_item_id: "ema", item_name: "Ema Datshi" }),
    ]);
    expect(bulk.map((g) => g.first.item_name).sort()).toEqual(["Ema Datshi", "Pork Momo"]);
  });

  // Lines that were started before the group id existed keep the old grouping until they clear.
  it("lines started without a group id are still grouped by their start time, and never join a press that has an id", () => {
    const old = (at: number, over: Partial<QueueLine>) => line({ status: "preparing", preparing_started_at: ago(at), ...over });
    const { bulk } = preparingQueue([
      old(30_000, { order_id: "o1", table_number: "T1" }),
      old(29_990, { order_id: "o2", table_number: "T2" }),
      press("new", 29_995, { order_id: "o3", table_number: "T3" }),
      press("new", 29_995, { order_id: "o4", table_number: "T4" }),
    ]);
    expect(bulk.map(dishOf).sort()).toEqual([["o1", "o2"], ["o3", "o4"]]);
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

// The bulk card used to show only the dish's own note, so a table's instruction ("no chilli for this table") vanished
// when its dish was grouped with another table's. Every table now carries its notes behind its quantity.
describe("a table's own note on a bulk card", () => {
  const bulkOf = (lines: QueueLine[], column: "new" | "preparing") => {
    if (column === "new") {
      const item = newQueue(lines)[0];
      return item.kind === "bulk" ? item.group : undefined;
    }
    return preparingQueue(lines).bulk[0];
  };
  const started = (over: Partial<QueueLine>) => ({ status: "preparing" as const, preparing_started_at: ago(MIN), ...over });

  for (const column of ["new", "preparing"] as const) {
    const make = (over: Partial<QueueLine>) => line(column === "new" ? over : started(over));

    it(`${column}: shows each table's different note next to that table's quantity`, () => {
      const group = bulkOf(
        [
          make({ order_id: "o1", table_number: "T1", quantity: 2, special_note: "No chilli for this table" }),
          make({ order_id: "o2", table_number: "T2", quantity: 3, special_note: "Extra chilli" }),
        ],
        column,
      );
      expect(group?.tables).toEqual([
        { order_id: "o1", table_number: "T1", bill_since: null, quantity: 2, go: 0, notes: ["No chilli for this table"] },
        { order_id: "o2", table_number: "T2", bill_since: null, quantity: 3, go: 0, notes: ["Extra chilli"] },
      ]);
    });

    it(`${column}: still shows the note when two tables have the same nonempty note`, () => {
      const group = bulkOf(
        [
          make({ order_id: "o1", table_number: "T1", special_note: "Allergy: peanuts" }),
          make({ order_id: "o2", table_number: "T2", special_note: "Allergy: peanuts" }),
        ],
        column,
      );
      expect(group?.tables.map((t) => t.notes)).toEqual([["Allergy: peanuts"], ["Allergy: peanuts"]]);
    });

    it(`${column}: a table with no note has none, next to a table that has one`, () => {
      const group = bulkOf(
        [
          make({ order_id: "o1", table_number: "T1", special_note: null }),
          make({ order_id: "o2", table_number: "T2", special_note: "Less salt" }),
          make({ order_id: "o3", table_number: "T3", special_note: "   " }),
        ],
        column,
      );
      expect(group?.tables).toEqual([
        { order_id: "o1", table_number: "T1", bill_since: null, quantity: 1, go: 0, notes: [] },
        { order_id: "o2", table_number: "T2", bill_since: null, quantity: 1, go: 0, notes: ["Less salt"] },
        { order_id: "o3", table_number: "T3", bill_since: null, quantity: 1, go: 0, notes: [] },
      ]);
    });
  }

  it("keeps each bill's own notes, even when two bills sit at one table number", () => {
    const group = bulkOf(
      [
        line({ order_id: "o1", table_number: "T1", special_note: "No chilli" }),
        line({ order_id: "o2", table_number: "T1", special_note: "No chilli" }),
        line({ order_id: "o3", table_number: "T1", special_note: "Extra rice" }),
        line({ order_id: "o4", table_number: "T2" }),
      ],
      "new",
    );
    expect(group?.tables.map((t) => [t.order_id, t.quantity, t.notes])).toEqual([
      ["o1", 1, ["No chilli"]],
      ["o2", 1, ["No chilli"]],
      ["o3", 1, ["Extra rice"]],
      ["o4", 1, []],
    ]);
  });
});

// Two groups' bills at one table (plan next-party 3.4, D29, S5): every ticket names its bill by its start time, and nothing
// merges across bills.
describe("two bills at one table", () => {
  // 3:30 pm and 4:30 pm in Bhutan (UTC+6)
  const FIRST = "2026-12-04T09:30:00.000Z";
  const SECOND = "2026-12-04T10:30:00.000Z";
  const bill = (orderId: string, since: string, over: Partial<QueueLine> = {}) =>
    line({ order_id: orderId, table_number: "1", bill_since: since, ...over });

  it("labels a bill with its start time, one bill or several, and plain when it has no dish yet", () => {
    expect(billLabel("1", FIRST)).toBe("T1 · 3:30 pm");
    expect(billLabel("T1", SECOND)).toBe("T1 · 4:30 pm");
    expect(billLabel("Garden 3", FIRST)).toBe("Garden 3 · 3:30 pm");
    expect(billLabel("1", null)).toBe("T1");
    expect(billSince(FIRST)).toBe("since 3:30 pm");
    expect(billSince(SECOND)).toBe("since 4:30 pm");
    expect(billSince(null)).toBeNull();
  });

  it("a bulk group lists the two bills separately, each with its own quantity and notes", () => {
    const item = newQueue([
      bill("a", FIRST, { quantity: 1, special_note: "No chilli" }),
      bill("b", SECOND, { quantity: 2, special_note: "Extra rice" }),
      line({ order_id: "c", table_number: "2", bill_since: FIRST, quantity: 1 }),
    ])[0];
    expect(item.kind).toBe("bulk");
    if (item.kind !== "bulk") return;
    expect(item.group.quantity).toBe(4);
    expect(item.group.tables.map((t) => [billLabel(t.table_number, t.bill_since), t.quantity, t.notes])).toEqual([
      ["T1 · 3:30 pm", 1, ["No chilli"]],
      ["T1 · 4:30 pm", 2, ["Extra rice"]],
      ["T2 · 3:30 pm", 1, []],
    ]);
  });

  it("two bills with the same dish are a bulk group even though it is one table", () => {
    const { bulk, single } = splitBulk([bill("a", FIRST), bill("b", SECOND)]);
    expect(bulk).toHaveLength(1);
    expect(single).toHaveLength(0);
  });

  it("the Preparing and Ready columns have a card per bill, each with its own start time", () => {
    const made = (orderId: string, since: string, over: Partial<QueueLine> = {}) =>
      bill(orderId, since, { status: "preparing", preparing_started_at: ago(MIN), menu_item_id: `m${orderId}`, item_name: `Dish ${orderId}`, ...over });
    const cards = preparingQueue([made("a", FIRST), made("b", SECOND)]).tables;
    expect(cards.map((c) => [c.order_id, c.table_number, billSince(c.bill_since)])).toEqual([
      ["a", "1", "since 3:30 pm"],
      ["b", "1", "since 4:30 pm"],
    ]);
    const ready = readyQueue([
      bill("a", FIRST, { status: "ready", ready_at: ago(2 * MIN) }),
      bill("b", SECOND, { status: "ready", ready_at: ago(1 * MIN) }),
    ]);
    expect(ready.map((c) => [c.order_id, c.bill_since])).toEqual([
      ["a", FIRST],
      ["b", SECOND],
    ]);
  });

  it("a Start on one bill's dish moves only that bill's line", () => {
    const rows = newQueue([bill("a", FIRST), bill("b", SECOND, { menu_item_id: "ema", item_name: "Ema Datshi" })]);
    const first = rows[0];
    expect(first.kind).toBe("row");
    if (first.kind !== "row") return;
    expect(movesOf(first.row.lines).map((m) => m.orderId)).toEqual(["a"]);
  });
});
