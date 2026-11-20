// Shows the same dish once, with a count, where the restaurant reads an order (station tickets, the owner's
// order summary, the receipt). Display only: the lines themselves, their ids, their totals and the database are
// not changed, so an action on a merged row still reaches every line behind it (`members`).

import { round2 } from "@/lib/utils/split-bill";

export type LineGroup<T> = {
  /** The first line of the group: what the row shows (name, size, note, price). */
  line: T;
  /** The sum of the quantities of every line in the group. */
  quantity: number;
  /** Every line in the group, in their original order. */
  members: T[];
};

// A line whose key is null is never merged. Groups keep the order of their first line.
export function groupLines<T extends { quantity: number }>(lines: T[], keyOf: (line: T) => string | null): LineGroup<T>[] {
  const groups: LineGroup<T>[] = [];
  const byKey = new Map<string, LineGroup<T>>();
  for (const line of lines) {
    const key = keyOf(line);
    const found = key === null ? undefined : byKey.get(key);
    if (found) {
      found.quantity += line.quantity;
      found.members.push(line);
      continue;
    }
    const group: LineGroup<T> = { line, quantity: line.quantity, members: [line] };
    groups.push(group);
    if (key !== null) byKey.set(key, group);
  }
  return groups;
}

const key = (...parts: Array<string | number | null | undefined>) => parts.map((p) => p ?? "").join("\u0000");

/** A station ticket: the same dish, size and note in the same state (a started line never merges with a waiting one). */
export const stationLineKey = (l: { menu_item_id: string; size_id: string; note: string | null; status: string }) =>
  key(l.menu_item_id, l.size_id, l.note, l.status);

/** The "To serve" list, which has no ids for the dish: name, size, note and the station that made it. */
export const readyLineKey = (l: { item_name: string; size_name: string; note: string | null; station: string }) =>
  key(l.item_name, l.size_name, l.note, l.station);

/** The owner's order summary: same dish, size, price, note and state. A line without an id (an old order) is never merged. */
export const orderLineKey = (l: {
  line_id?: string;
  menu_item_id: string;
  size_id: string;
  unit_price: number;
  note?: string;
  status: string;
}) => (l.line_id ? key(l.menu_item_id, l.size_id, l.unit_price, l.note, l.status) : null);

/** The receipt names no ids, so the same name, size and price. */
export const receiptLineKey = (l: { item_name: string; size_name: string; unit_price: number }) =>
  key(l.item_name, l.size_name, l.unit_price);

/** One receipt row per dish: quantities and subtotals add up, so the receipt's subtotal does not move. */
export function mergeReceiptLines<T extends { quantity: number; subtotal: number; item_name: string; size_name: string; unit_price: number }>(
  lines: T[],
): T[] {
  return groupLines(lines, receiptLineKey).map((g) =>
    g.members.length === 1
      ? g.line
      : { ...g.line, quantity: g.quantity, subtotal: round2(g.members.reduce((sum, m) => sum + m.subtotal, 0)) },
  );
}
