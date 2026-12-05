// The small pure parts of the owner's Requests view, apart from the component so they can be tested.

import type { SessionBoard } from "@/lib/actions/session/actions";
import type { LeftGuest, TableGuest, WaitingGuest } from "@/lib/sessions/service";
import { formatElapsed } from "@/lib/utils/ticket-age";
import { APP_TIME_ZONE } from "@/lib/utils/timezone";

// "ends in 3 min" for a request that runs out, so the owner knows how long it will wait for them.
export const endsIn = (expiresAt: string, now: number): string => {
  const left = new Date(expiresAt).getTime() - now;
  if (left <= 0) return "ending now";
  return left < 60_000 ? "ends in under a minute" : `ends in ${formatElapsed(left)}`;
};

// "Asked 2 min ago", or "Asked just now" (not "Asked just now ago").
export const askedAgo = (askedAt: string, now: number): string => {
  const ago = formatElapsed(now - new Date(askedAt).getTime());
  return ago === "just now" ? "Asked just now" : `Asked ${ago} ago`;
};

// How long the guest has waited, as its colour: plain, then amber from 40% of the time a request is kept, then red from
// 80%, when it is about to drop. Read from the request's own window, so it follows the restaurant's setting (5 minutes:
// amber at 2, red at 4).
export const waitTone = (askedAt: string, expiresAt: string, now: number): "fresh" | "warn" | "late" => {
  const asked = new Date(askedAt).getTime();
  const window = new Date(expiresAt).getTime() - asked;
  if (!(window > 0)) return "fresh";
  const share = (now - asked) / window;
  return share >= 0.8 ? "late" : share >= 0.4 ? "warn" : "fresh";
};

// What the badge on the Requests tab counts: everything the owner is being asked, and nothing that is only a table.
export const pendingCount = (board: SessionBoard | null): number =>
  board
    ? board.firstOrders.length +
      board.largeOrders.length +
      board.resumes.length +
      board.joins.length
    : 0;

// What is left of a day-long phone block, as the owner reads it: "40 min", "1 hour", "23 hours".
export const blockedLeftText = (blockedUntil: string, now: number): string => {
  const minutes = Math.max(1, Math.ceil((new Date(blockedUntil).getTime() - now) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return `${hours} hour${hours === 1 ? "" : "s"}`;
};

// ---------------------------------------------------------------------------
// Who is at the table (plan next-party 3.7): the words under each name on the owner's table card
// ---------------------------------------------------------------------------

// "3:31 pm" in Bhutan time, or "just now" within the last minute.
export const clockTime = (iso: string, now: number): string => {
  const at = new Date(iso).getTime();
  if (now - at < 60_000) return "just now";
  return new Date(at)
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: APP_TIME_ZONE })
    .toLowerCase();
};

// The main line is the guest's name, or "Guest 2" when there is none to show. The small line under it keeps the guest
// number (staff still ask "who is Guest 2?") and when they came in: "Guest 1 · started the order 3:28 pm", or
// "Guest 2 · joined 3:31 pm" for everyone else, a captain the table was given to included (the badge says Captain).
// Someone let back in after being removed came "back", and a third line says when they were removed and the guest
// number they had then: "removed 3:30 pm (was Guest 2)".
export function guestLines(g: TableGuest, now: number): { title: string; detail: string | null; earlier: string | null } {
  const when = g.joined_at ? clockTime(g.joined_at, now) : null;
  const wasRemoved = Boolean(g.removed_at);
  const came = !when ? null : g.is_captain && g.started_order ? `started the order ${when}` : `${wasRemoved ? "back" : "joined"} ${when}`;
  const detail = [g.name ? `Guest ${g.guest_number}` : null, came].filter(Boolean).join(" · ");
  const earlier = g.removed_at
    ? `removed ${clockTime(g.removed_at, now)}${g.was_guest ? ` (was Guest ${g.was_guest})` : ""}`
    : null;
  return { title: g.name ?? `Guest ${g.guest_number}`, detail: detail || null, earlier };
}

// Someone waiting to be let in, laid out like a guest: the name, and under it "Guest 4 · asked 2 min ago".
export function waitingLines(w: WaitingGuest, now: number): { title: string; detail: string } {
  const ago = formatElapsed(now - new Date(w.asked_at).getTime());
  const asked = ago === "just now" ? "asked just now" : `asked ${ago} ago`;
  return { title: w.name ?? `Guest ${w.guest_number}`, detail: w.name ? `Guest ${w.guest_number} · ${asked}` : asked };
}

// Someone who was at the table and was removed (their dishes stay on the bill), laid out like a guest: the name, and
// under it "Guest 3 · removed 3:30 pm".
export function leftLines(l: LeftGuest, now: number): { title: string; detail: string } {
  const removed = `removed ${clockTime(l.left_at, now)}`;
  return { title: l.name ?? `Guest ${l.guest_number}`, detail: l.name ? `Guest ${l.guest_number} · ${removed}` : removed };
}

// A guest in a question to the owner: "Karma (Guest 2)", or "guest 2" when there is no name to show.
export const guestLabel = (name: string | null | undefined, guestNumber: number): string =>
  name ? `${name} (Guest ${guestNumber})` : `guest ${guestNumber}`;

// The dishes still being made for a group, in the owner's confirmation when they seat the next group or seat a phone as a
// new group (plan next-party 3.3, D13): "2 dishes are still being made for this group (1 × Ema Datshi, 1 × Suja). They
// stay on their bill." Empty when everything is served.
export function notServedSentence(dishes: Array<{ item_name: string; size_name: string; quantity: number }>): string {
  const total = dishes.reduce((sum, d) => sum + d.quantity, 0);
  if (total === 0) return "";
  const list = dishes
    .map((d) => `${d.quantity} × ${d.item_name}${d.size_name === "Regular" ? "" : ` (${d.size_name})`}`)
    .join(", ");
  return `${total === 1 ? "1 dish is" : `${total} dishes are`} still being made for this group (${list}). They stay on their bill.`;
}
