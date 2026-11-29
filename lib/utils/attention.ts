// The alert centre's rules, as plain functions (plan "staff notifications", 5.1). components/staff/StaffAlerts.tsx
// runs them on every read of /api/staff/attention; here they can be tested with plain data.
import type { AttentionItem, AttentionKind } from "@/lib/staff/attention";

/** What the screens call each kind (the Requests tab's card tags). */
export const KIND_LABEL: Record<AttentionKind, string> = {
  first_order: "First order",
  large_order: "Large order",
  resume: "Continue the tab",
  join: "Wants to join",
  waiter_call: "Calling a waiter",
  new_order: "New order",
};

/** Stays until it is answered (a request or a call), rather than until it is seen (a new order). */
export const isRequestKind = (kind: AttentionKind) => kind !== "new_order";

/** Still needs someone: a request, or a call nobody is on the way to yet. These ring, repeat and count. */
export const needsSomeone = (item: AttentionItem) => isRequestKind(item.kind) && item.state !== "on_the_way";

/**
 * The items that arrived since the last read. The first read (nothing known yet) only records what is there: what was
 * waiting when the screen opened is shown, but does not ring.
 */
export function arrivals(known: ReadonlySet<string> | null, items: AttentionItem[]): AttentionItem[] {
  if (known === null) return [];
  return items.filter((item) => !known.has(item.id));
}

/** Which sound one read rings: at most one. A call first (someone is waiting at a table), then a request, then an order. */
export function ringFor(fresh: AttentionItem[]): "call" | "request" | "order" | null {
  const ringing = fresh.filter((item) => item.kind === "new_order" || needsSomeone(item));
  if (ringing.some((item) => item.kind === "waiter_call")) return "call";
  if (ringing.some((item) => isRequestKind(item.kind))) return "request";
  if (ringing.length > 0) return "order";
  return null;
}

/** The number on the bell and the sidebar: every request or call still needing someone, and the new orders not seen yet. */
export function badgeCount(items: AttentionItem[], seenOrders: ReadonlySet<string>): number {
  return items.filter((item) => (isRequestKind(item.kind) ? needsSomeone(item) : !seenOrders.has(item.id))).length;
}

/** "now", "1 min", "12 min": how long ago, as the Requests cards say it. */
export function ageText(at: string, now: number): string {
  const minutes = Math.floor((now - new Date(at).getTime()) / 60_000);
  return minutes < 1 ? "now" : `${minutes} min`;
}
