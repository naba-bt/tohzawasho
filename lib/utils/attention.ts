// The alert centre's rules, as plain functions (plan "staff notifications", 5.1). components/staff/StaffAlerts.tsx
// runs them on every read of /api/staff/attention; here they can be tested with plain data.
import type { AttentionItem, AttentionKind } from "@/lib/staff/attention";

/** What the screens call each kind (the Requests tab's card tags). */
export const KIND_LABEL: Record<AttentionKind, string> = {
  first_order: "First order",
  large_order: "Large order",
  resume: "Continue the tab",
  join: "Wants to join",
  new_order: "New order",
};

export const isRequestKind = (kind: AttentionKind) => kind !== "new_order";

/**
 * The items that arrived since the last read. The first read (nothing known yet) only records what is there: what was
 * waiting when the screen opened is shown, but does not ring.
 */
export function arrivals(known: ReadonlySet<string> | null, items: AttentionItem[]): AttentionItem[] {
  if (known === null) return [];
  return items.filter((item) => !known.has(item.id));
}

/** Which sound one read rings: at most one, the request's when anything new needs an answer. */
export function ringFor(fresh: AttentionItem[]): "request" | "order" | null {
  if (fresh.some((item) => isRequestKind(item.kind))) return "request";
  if (fresh.length > 0) return "order";
  return null;
}

/** The number on the bell and the sidebar: every request still waiting, and the new orders not seen yet. */
export function badgeCount(items: AttentionItem[], seenOrders: ReadonlySet<string>): number {
  return items.filter((item) => isRequestKind(item.kind) || !seenOrders.has(item.id)).length;
}

/** "now", "1 min", "12 min": how long ago, as the Requests cards say it. */
export function ageText(at: string, now: number): string {
  const minutes = Math.floor((now - new Date(at).getTime()) / 60_000);
  return minutes < 1 ? "now" : `${minutes} min`;
}
