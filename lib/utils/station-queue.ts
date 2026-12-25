// How a station screen lays out its lines (decision of 2026-11-21): first come first served, by DISH, not a card
// per table. Kept apart from the screen so it can be tested without a browser.
//
//   New        a row per dish (the same dish, size and note of one table is one row with a count), oldest first.
//              The same dish, size and note still waiting from 2 or more tables, whenever they were ordered, is one
//              BULK group: "5 × Pork Momo, T1 ×2, T2 ×3", one Start. Time only orders the cards (a group sits where
//              its oldest order would); it does not decide what is grouped. Once Start is pressed the dishes leave.
//   Preparing  bulk groups first (one Ready for the whole group: dishes of the same kind started in the same press),
//              then a card per table whose dishes each have their own Ready.
//   Ready      a card per table, waiting to be served.
//
// Grouping is only a view: every line is on the screen the moment it is placed, and starting or finishing a
// group moves exactly the lines it shows.

import type { LineMove } from "@/lib/orders/line-moves";
import type { StationTicket, StationTicketLine } from "@/lib/orders/service";
import { groupLines, stationLineKey } from "@/lib/utils/group-lines";
import { billClock } from "@/lib/utils/table-bills";
import { readyText, waitingText } from "@/lib/utils/ticket-age";

export type QueueLine = StationTicketLine & {
  order_id: string;
  /** "takeaway": `table_number` is its label ("Takeaway · Karma"), not a table. */
  kind: "table" | "takeaway";
  table_number: string;
  // when the line's bill began (the ticket's `bill_since`)
  bill_since: string | null;
  special_note: string | null;
};

// One dish of one table: lines of the same dish, size, note and status merge into a row with a count.
export type DishRow = {
  key: string;
  order_id: string;
  kind: "table" | "takeaway";
  table_number: string;
  bill_since: string | null;
  special_note: string | null;
  first: QueueLine;
  lines: QueueLine[];
  quantity: number;
  since: string;
};

// The same dish waiting (or started in the same press) for 2 or more tables.
export type BulkGroup = {
  key: string;
  first: QueueLine;
  lines: QueueLine[];
  quantity: number;
  // Each table's quantity and its own note(s) ("no chilli for this table"), so the card can show an instruction the
  // grouping would otherwise hide. One entry per BILL, not per table: two groups' bills at one table are listed
  // separately and never share notes ("T1 · 3:30 pm ×1, T1 · 4:30 pm ×2"). A bill's notes are its distinct, nonempty
  // special notes.
  tables: Array<{ order_id: string; table_number: string; bill_since: string | null; quantity: number; go: number; notes: string[] }>;
  /** How many of the group's portions are to take away (the rest are eaten here). */
  go: number;
  since: string;
};

export type TableCard = {
  order_id: string;
  kind: "table" | "takeaway";
  table_number: string;
  bill_since: string | null;
  special_note: string | null;
  rows: DishRow[];
  since: string;
};

export type NewItem = { kind: "bulk"; group: BulkGroup } | { kind: "row"; row: DishRow };

// "T4" for a table numbered 4 or T4; a name ("Garden 3") is shown as it is.
export const tableLabel = (tableNumber: string) =>
  /^t?\d+$/i.test(tableNumber) ? `T${tableNumber.replace(/^t/i, "")}` : tableNumber;

// "T1 · 3:30 pm": the table with its bill's start time, on every ticket whether the table has one bill or several
// (plan next-party 3.4, D29). A bill with no dish yet has no time: "T1".
export const billLabel = (tableNumber: string, billSince: string | null) => {
  const clock = billClock(billSince);
  return clock ? `${tableLabel(tableNumber)} · ${clock}` : tableLabel(tableNumber);
};

// "since 3:30 pm": said small beside a ticket's table name; empty for a bill with no dish yet.
export const billSince = (billSince: string | null) => {
  const clock = billClock(billSince);
  return clock ? `since ${clock}` : null;
};

export const dishName = (line: Pick<QueueLine, "item_name" | "size_name">) =>
  line.size_name === "Regular" ? line.item_name : `${line.item_name} (${line.size_name})`;

export function flattenTickets(tickets: StationTicket[]): QueueLine[] {
  return tickets.flatMap((t) =>
    t.lines.map((l) => ({
      ...l,
      order_id: t.order_id,
      kind: t.kind,
      table_number: t.table_number,
      bill_since: t.bill_since,
      special_note: t.special_note,
    })),
  );
}

const oldest = (times: string[]) => times.reduce((a, b) => (a < b ? a : b));

const byAge = <T extends { since: string; key: string }>(a: T, b: T) =>
  a.since < b.since ? -1 : a.since > b.since ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0;

const sinceOf = (line: QueueLine) => (line.status === "ready" ? (line.ready_at ?? line.placed_at) : line.placed_at);

function rowsOf(lines: QueueLine[]): DishRow[] {
  const byOrder = new Map<string, QueueLine[]>();
  for (const line of lines) byOrder.set(line.order_id, [...(byOrder.get(line.order_id) ?? []), line]);
  const rows: DishRow[] = [];
  for (const [orderId, orderLines] of byOrder) {
    for (const g of groupLines(orderLines, stationLineKey)) {
      rows.push({
        key: `${orderId}|${g.line.id}`,
        order_id: orderId,
        kind: g.line.kind,
        table_number: g.line.table_number,
        bill_since: g.line.bill_since,
        special_note: g.line.special_note,
        first: g.line,
        lines: g.members,
        quantity: g.quantity,
        since: oldest(g.members.map(sinceOf)),
      });
    }
  }
  return rows;
}

// A dish to go is cooked in the same batch as the same dish eaten here: only the pack-up differs. So a bulk group holds
// both, and says how many of its portions are to go (`go`, and per table). The two are still separate rows on a table's
// own card, because they are handed over differently.
const dishKey = (l: QueueLine) => [l.menu_item_id, l.size_id, l.note ?? ""].join("|");
const goOf = (lines: QueueLine[]) => lines.reduce((n, l) => n + (l.to_go ? l.quantity : 0), 0);

// Only for lines started before preparation-group ids existed (migration 032): dishes started within this long of
// each other are taken to be one press. Lines with an id never use this.
const STARTED_TOGETHER_MS = 5_000;

// Buckets of lines that could be one group: 2 or more tables make a bulk group, anything less stays single.
function toGroups(buckets: Array<[string, QueueLine[]]>): { bulk: BulkGroup[]; single: QueueLine[] } {
  const bulk: BulkGroup[] = [];
  const single: QueueLine[] = [];
  for (const [key, group] of buckets) {
    if (new Set(group.map((l) => l.order_id)).size < 2) {
      single.push(...group);
      continue;
    }
    const tables = new Map<string, { table_number: string; bill_since: string | null; quantity: number; go: number; notes: string[] }>();
    for (const l of group) {
      const entry = tables.get(l.order_id) ?? { table_number: l.table_number, bill_since: l.bill_since, quantity: 0, go: 0, notes: [] };
      entry.quantity += l.quantity;
      if (l.to_go) entry.go += l.quantity;
      const note = l.special_note?.trim();
      if (note && !entry.notes.includes(note)) entry.notes.push(note);
      tables.set(l.order_id, entry);
    }
    bulk.push({
      key,
      first: group[0],
      lines: group,
      quantity: group.reduce((n, l) => n + l.quantity, 0),
      go: goOf(group),
      tables: [...tables].map(([order_id, entry]) => ({ order_id, ...entry })),
      since: oldest(group.map(sinceOf)),
    });
  }
  return { bulk, single };
}

function byDish(lines: QueueLine[]): Map<string, QueueLine[]> {
  const buckets = new Map<string, QueueLine[]>();
  for (const line of lines) buckets.set(dishKey(line), [...(buckets.get(dishKey(line)) ?? []), line]);
  return buckets;
}

// Waiting lines (New): the same dish, size and note from 2 or more tables is bulk, whenever it was ordered.
export function splitBulk(lines: QueueLine[]): { bulk: BulkGroup[]; single: QueueLine[] } {
  return toGroups([...byDish(lines)]);
}

// Lines being made (Preparing): the same dish, size and note from 2 or more tables that one Start press moved is one
// group, so one Ready covers exactly what was started together. The press is named by the preparation-group id it
// stamped on its lines, so another press (another cook, a later arrival) is its own group however close in time.
// Lines with no id (started before ids existed) are grouped the old way, by start times a few seconds apart, among
// themselves only.
export function splitBulkStarted(lines: QueueLine[]): { bulk: BulkGroup[]; single: QueueLine[] } {
  const startedAt = (l: QueueLine) => Date.parse(l.preparing_started_at ?? l.placed_at);
  const buckets: Array<[string, QueueLine[]]> = [];

  const byPress = new Map<string, QueueLine[]>();
  const unnamed: QueueLine[] = [];
  for (const line of lines) {
    if (!line.preparation_group_id) {
      unnamed.push(line);
      continue;
    }
    const key = `${dishKey(line)}|press:${line.preparation_group_id}`;
    byPress.set(key, [...(byPress.get(key) ?? []), line]);
  }
  buckets.push(...byPress);

  for (const [key, group] of byDish(unnamed)) {
    const ordered = [...group].sort((a, b) => startedAt(a) - startedAt(b) || (a.id < b.id ? -1 : 1));
    let current: QueueLine[] = [];
    const flush = () => {
      if (current.length > 0) buckets.push([`${key}|${current[0].preparing_started_at ?? current[0].placed_at}`, current]);
    };
    for (const line of ordered) {
      if (current.length > 0 && startedAt(line) - startedAt(current[current.length - 1]) > STARTED_TOGETHER_MS) {
        flush();
        current = [];
      }
      current.push(line);
    }
    flush();
  }
  return toGroups(buckets);
}

function cardsOf(lines: QueueLine[]): TableCard[] {
  const byOrder = new Map<string, DishRow[]>();
  for (const row of rowsOf(lines)) byOrder.set(row.order_id, [...(byOrder.get(row.order_id) ?? []), row]);
  return [...byOrder].map(([orderId, rows]) => {
    const sorted = rows.sort(byAge);
    return {
      order_id: orderId,
      kind: sorted[0].kind,
      table_number: sorted[0].table_number,
      bill_since: sorted[0].bill_since,
      special_note: sorted[0].special_note,
      rows: sorted,
      since: sorted[0].since,
    };
  });
}

export function newQueue(lines: QueueLine[]): NewItem[] {
  const { bulk, single } = splitBulk(lines.filter((l) => l.status === "pending"));
  const items: Array<NewItem & { since: string; key: string }> = [
    ...bulk.map((group) => ({ kind: "bulk" as const, group, since: group.since, key: group.key })),
    ...rowsOf(single).map((row) => ({ kind: "row" as const, row, since: row.since, key: row.key })),
  ];
  return items.sort(byAge);
}

export function preparingQueue(lines: QueueLine[]): { bulk: BulkGroup[]; tables: TableCard[] } {
  const { bulk, single } = splitBulkStarted(lines.filter((l) => l.status === "preparing"));
  return { bulk: bulk.sort(byAge), tables: cardsOf(single).sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0)) };
}

// Preparing as the cook sees it (decision of 2026-12-12): by DISH, like New, because dishes are cooked together, not by
// table. A dish started for 2 or more tables in one press stays one bulk group; any other started dish is its own row
// (one table's lines of that dish). Oldest first, so a dish keeps its place in the queue whichever way it got there.
// Tables only come back in Ready, where dishes are handed over per table.
export function preparingItems(lines: QueueLine[]): NewItem[] {
  const { bulk, single } = splitBulkStarted(lines.filter((l) => l.status === "preparing"));
  const items: Array<NewItem & { since: string; key: string }> = [
    ...bulk.map((group) => ({ kind: "bulk" as const, group, since: group.since, key: group.key })),
    ...rowsOf(single).map((row) => ({ kind: "row" as const, row, since: row.since, key: row.key })),
  ];
  return items.sort(byAge);
}

export function readyQueue(lines: QueueLine[]): TableCard[] {
  return cardsOf(lines.filter((l) => l.status === "ready")).sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0));
}

// "Waiting 4 min" for a dish that is not ready yet, "Ready 2 min ago" for one that is.
export const ageText = (status: QueueLine["status"], since: string, now: number) =>
  status === "ready" ? readyText(since, now) : waitingText(since, now);

// The lines of a row or a bulk group, as the per-order moves a press sends.
export function movesOf(lines: QueueLine[]): LineMove[] {
  const byOrder = new Map<string, string[]>();
  for (const l of lines) byOrder.set(l.order_id, [...(byOrder.get(l.order_id) ?? []), l.id]);
  return [...byOrder].map(([orderId, lineIds]) => ({ orderId, lineIds }));
}

// The owner cancelled a table's dishes (plan next-party section 10). Only a dish that was being made (or ready) calls for
// "Stop making": it is on the stove. A dish nobody had started simply leaves the New column, so it gets at most a quiet
// line. `stop` and `left` split one table's cancelled lines that way, and a table with nothing in `stop` is a quiet one
// (no alarm, no red).
export type CancelledLine = { id: string; item_name: string; size_name: string; quantity: number; started: boolean };

export function splitCancellation<L extends CancelledLine>(lines: L[]): { stop: L[]; left: L[] } {
  return { stop: lines.filter((l) => l.started), left: lines.filter((l) => !l.started) };
}

/** "2 × Ema Datshi, 1 × Pork Momo (Large)": the same dish of one table counted once. */
export function dishesText(lines: CancelledLine[]): string {
  const rows = new Map<string, { name: string; quantity: number }>();
  for (const l of lines) {
    const name = dishName(l);
    const row = rows.get(name) ?? { name, quantity: 0 };
    row.quantity += l.quantity;
    rows.set(name, row);
  }
  return [...rows.values()].map((r) => `${r.quantity} × ${r.name}`).join(", ");
}
