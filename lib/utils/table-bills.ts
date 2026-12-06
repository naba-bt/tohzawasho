// Bills at a table, for the Orders screen (plan next-party 3.4 and 6.2). A table can hold several unpaid bills once PR 5
// seats a next group; the screen shows one card per bill, labelled with the bill's start time ("Table 1 · 3:30 pm"),
// and a live update changes the bill it names, never "the table's order". Kept apart from the screen so it can be tested.
import type { Order, TableWithOrder } from "@/lib/types/order";
import { compareTableNumbers } from "@/lib/utils/table-sort";
import { tableRank } from "@/lib/utils/table-status";
import { APP_TIME_ZONE } from "@/lib/utils/timezone";

/** Every unpaid bill at the table, oldest first (a table made by an older build of the screen has `active_order` only). */
export const billsOf = (table: TableWithOrder): Order[] => table.active_orders ?? (table.active_order ? [table.active_order] : []);

// Oldest first: by the time of the first dish; a bill without one yet by its creation, after those with one.
export function byBillAge(a: Order, b: Order): number {
  if (a.since && b.since) return a.since < b.since ? -1 : a.since > b.since ? 1 : a.id.localeCompare(b.id);
  if (a.since) return -1;
  if (b.since) return 1;
  return new Date(a.created_at).getTime() - new Date(b.created_at).getTime() || a.id.localeCompare(b.id);
}

/** The table with these bills (oldest first); `active_order` stays the oldest for the screens that read one. */
export function withBills(table: TableWithOrder, bills: Order[]): TableWithOrder {
  const sorted = [...bills].sort(byBillAge);
  return { ...table, active_orders: sorted, active_order: sorted[0] ?? null };
}

/**
 * The tables after one order changed (an order row arrived on the live stream). The bill is found by its id, wherever it
 * was, and replaced where it is now: an open bill is added to or updated at its table, a paid or written-off bill is
 * dropped, a bill moved to another table leaves the old table. Other bills at the same table are never touched.
 * A change that carries no `since` keeps the one the screen already had.
 */
export function applyOrderChange(tables: TableWithOrder[], order: Order): TableWithOrder[] {
  const open = order.payment_status === "pending";
  return tables.map((table) => {
    const bills = billsOf(table);
    const before = bills.find((b) => b.id === order.id);
    const here = table.id === order.table_id && open;
    if (!before && !here) return table;
    const rest = bills.filter((b) => b.id !== order.id);
    if (!here) return withBills(table, rest);
    return withBills(table, [...rest, { ...order, since: order.since ?? before?.since ?? null }]);
  });
}

// A refresh can be served from a cache a few seconds old (a guest's later round does not clear it), older than what a
// live update has already shown. Bill by bill the newer copy wins (by `updated_at`), and a bill this device heard about
// live in the last half minute is kept when the refresh does not have it yet. "Heard" is this device's own clock at the
// moment the live update arrived (`heardAt`), never the server's `updated_at`, so a device clock that is off cannot keep
// a bill longer, and a bill nobody updated live (one whose removal was missed) goes at once.
// Each bill then goes to the table its own `table_id` names, not the table the refresh listed it under: a bill moved
// live to another table, which a stale refresh still lists at the old one, stays at the new one. The next refresh
// settles anything else.
export const REFRESH_KEEP_MS = 30_000;
export function mergeRefresh(
  current: TableWithOrder[],
  fetched: TableWithOrder[],
  heardAt: Map<string, number>,
  now: number,
): TableWithOrder[] {
  const known = new Map(current.flatMap((t) => billsOf(t).map((b) => [b.id, b] as const)));
  const fetchedIds = new Set(fetched.flatMap((t) => billsOf(t).map((b) => b.id)));
  const tableIds = new Set(fetched.map((t) => t.id));
  const placed = new Map<string, Order[]>();
  // `listedAt`: the table the bill came under, used only when its own table is not in the refresh.
  const place = (listedAt: string, b: Order) => {
    const at = b.table_id !== null && tableIds.has(b.table_id) ? b.table_id : listedAt;
    placed.set(at, [...(placed.get(at) ?? []), b]);
  };
  for (const t of fetched) {
    for (const b of billsOf(t)) {
      const mine = known.get(b.id);
      place(t.id, mine && Date.parse(mine.updated_at) > Date.parse(b.updated_at) ? { ...mine, since: mine.since ?? b.since } : b);
    }
  }
  for (const t of current) {
    for (const b of billsOf(t)) {
      if (!fetchedIds.has(b.id) && now - (heardAt.get(b.id) ?? -Infinity) < REFRESH_KEEP_MS) place(t.id, b);
    }
  }
  return fetched.map((t) => {
    const bills = placed.get(t.id) ?? [];
    const listed = billsOf(t);
    return bills.length === listed.length && bills.every((b, i) => b === listed[i]) ? t : withBills(t, bills);
  });
}

/** The bill with this id, and the table it is at now. */
export function findBill(tables: TableWithOrder[], orderId: string): { table: TableWithOrder; bill: Order } | null {
  for (const table of tables) {
    const bill = billsOf(table).find((b) => b.id === orderId);
    if (bill) return { table, bill };
  }
  return null;
}

/** Occupied tables first (something ready to serve, then not started, then being made, then all served; the oldest bill
 *  first within each), then empty tables by number. A table with several bills ranks by its most urgent one. */
export function sortTables(tables: TableWithOrder[]): TableWithOrder[] {
  const rank = (t: TableWithOrder) => Math.min(...billsOf(t).map((b) => tableRank(b.items)));
  return [...tables].sort((a, b) => {
    const aBills = billsOf(a);
    const bBills = billsOf(b);
    if (aBills.length > 0 && bBills.length > 0) return rank(a) - rank(b) || byBillAge(aBills[0], bBills[0]);
    if (aBills.length > 0) return -1;
    if (bBills.length > 0) return 1;
    return compareTableNumbers(a.table_number, b.table_number);
  });
}

/** One card of the Orders screen: a bill, or an empty table. `key` is the bill's id (an empty table's own id). */
export type TableCard = { key: string; table: TableWithOrder; bill: Order | null };

/** A table with no bill is one card; a table with bills is one card per bill, oldest first. */
export const tableCards = (tables: TableWithOrder[]): TableCard[] =>
  tables.flatMap((table): TableCard[] => {
    const bills = billsOf(table);
    return bills.length === 0 ? [{ key: table.id, table, bill: null }] : bills.map((bill) => ({ key: bill.id, table, bill }));
  });

/** "3:30 pm" in Bhutan time, or null for a bill with no dish yet. */
export function billClock(since: string | null | undefined): string | null {
  if (!since) return null;
  const at = new Date(since);
  if (Number.isNaN(at.getTime())) return null;
  return at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: APP_TIME_ZONE }).toLowerCase();
}

/** "1 · 3:30 pm": a table number with its bill's start time, or the number alone before the first dish. */
export function billName(tableNumber: string, since: string | null | undefined): string {
  const clock = billClock(since);
  return clock ? `${tableNumber} · ${clock}` : tableNumber;
}

/** "Table 1 · 3:30 pm" (D29: on every bill, whether the table has one or several); "Table 1" before the first dish. */
export const billTitle = (tableNumber: string, since: string | null | undefined): string => `Table ${billName(tableNumber, since)}`;
