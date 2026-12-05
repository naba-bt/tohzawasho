// What a table's card says about its dishes (decision of 2026-11-21): instead of just "Occupied", the owner
// reads what needs doing: "2 ready to serve", "1 not started", "All served, ready to pay". Kept apart from the
// components so it can be tested without a browser. Counts are portions (quantity), not lines.

import type { ItemStatus } from "@/lib/types/order";

type Line = { status: ItemStatus; quantity: number };

export type StatusCounts = Record<ItemStatus, number>;

export function statusCounts(items: Line[]): StatusCounts {
  const counts: StatusCounts = { pending: 0, preparing: 0, ready: 0, served: 0 };
  for (const item of items) counts[item.status] += item.quantity;
  return counts;
}

// "pay" is the table as a whole: everything is served and the bill is next.
export type StatusPill = { key: string; text: string; tone: ItemStatus | "pay"; attention?: boolean };

// Ready first (it is what the owner acts on), then what has not started, what is being made, and what is done.
// With nothing left to do the card says it is ready to pay.
export function statusPills(items: Line[]): StatusPill[] {
  if (items.length === 0) return [];
  const c = statusCounts(items);
  const pills: StatusPill[] = [];
  if (c.ready) pills.push({ key: "ready", text: `${c.ready} ready to serve`, tone: "ready", attention: true });
  if (c.pending) pills.push({ key: "pending", text: `${c.pending} not started`, tone: "pending" });
  if (c.preparing) pills.push({ key: "preparing", text: `${c.preparing} preparing`, tone: "preparing" });
  if (!c.ready && !c.pending && !c.preparing) pills.push({ key: "paid", text: "All served · ready to pay", tone: "pay" });
  else if (c.served) pills.push({ key: "served", text: `${c.served} served`, tone: "served" });
  return pills;
}

// Which tables come first: something ready to serve, then something not started, then something being made,
// then all served; an empty table is last.
export function tableRank(items: Line[] | null | undefined): number {
  if (!items || items.length === 0) return 4;
  const c = statusCounts(items);
  if (c.ready) return 0;
  if (c.pending) return 1;
  if (c.preparing) return 2;
  return 3;
}

// The order of the dishes inside an open card: what the owner acts on first.
export const DISH_ROW_ORDER: Record<ItemStatus, number> = { ready: 0, pending: 1, preparing: 2, served: 3 };
