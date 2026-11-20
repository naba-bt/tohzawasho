// How a table's card looks when the table has asked for its bill (plan 9.1: grey empty, green ordering, orange
// needs you, blue bill asked for). Apart from the two table views so both say the same thing.

import { billAskedText } from "@/components/requests/helpers";

export type BillCard = { asked: false } | { asked: true; label: string; hint: string };

/**
 * A table that has an order and asked for the bill. A table with no order cannot be asking (paying closes the
 * table, and an emptied order clears the request), so a stale entry is ignored.
 */
export function billCard(hasOrder: boolean, askedAt: string | undefined, now: number): BillCard {
  if (!hasOrder || !askedAt) return { asked: false };
  return { asked: true, label: billAskedText(askedAt, now), hint: "Take payment, then close the table." };
}

/** Whether two answers say the same: a poll that finds nothing new must not redraw the screen. */
export function sameBills(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}
