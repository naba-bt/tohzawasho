// What a guest is told when their phone already has an order at another table (audit F19, issue #131). Pure, so a test
// can read it. It only informs: ordering here is allowed (a host may order for two tables), it just makes a second bill.

import type { ElsewhereOrder, ElsewhereState } from "@/lib/sessions/elsewhere";

export const ELSEWHERE_STATE_WORDS: Record<ElsewhereState, string> = {
  waiting_owner: "waiting for the owner",
  preparing: "being prepared",
  ready: "ready",
  served: "served, not paid yet",
};

export type ElsewhereNotice = { text: string; links: Array<{ label: string; href: string }> };

const tableName = (o: ElsewhereOrder) => `Table ${o.tableNumber}`;

/** The notice for the tables where this phone already has an order, or null when there are none. */
export function elsewhereNotice(orders: ElsewhereOrder[] | null | undefined): ElsewhereNotice | null {
  if (!orders || orders.length === 0) return null;
  const names = orders.map(tableName);
  const links = orders.map((o) => ({ label: `Go to ${tableName(o)}`, href: `/t/${encodeURIComponent(o.tableToken)}` }));
  if (orders.length === 1) {
    return { text: `You already have an order at ${names[0]} (${ELSEWHERE_STATE_WORDS[orders[0].state]}). Ordering here starts a separate bill.`, links };
  }
  const list = `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return { text: `You already have orders at ${list}. Ordering here starts a separate bill.`, links };
}
