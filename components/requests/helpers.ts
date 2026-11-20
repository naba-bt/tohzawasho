// The small pure parts of the owner's Requests view, apart from the component so they can be tested.

import type { SessionBoard } from "@/lib/actions/session/actions";
import { formatElapsed } from "@/lib/utils/ticket-age";

// "ends in 3 min" for a request that runs out, so the owner knows how long it will wait for them.
export const endsIn = (expiresAt: string, now: number): string => {
  const left = new Date(expiresAt).getTime() - now;
  if (left <= 0) return "ending now";
  return left < 60_000 ? "ends in under a minute" : `ends in ${formatElapsed(left)}`;
};

// What the badge on the Requests tab counts: everything the owner is being asked, a bill included, and
// nothing that is only a table.
export const pendingCount = (board: SessionBoard | null): number =>
  board
    ? board.firstOrders.length +
      board.largeOrders.length +
      board.resumes.length +
      board.joins.length +
      board.sessions.filter((s) => s.bill_requested_at).length
    : 0;

// What is left of a day-long phone block, as the owner reads it: "40 min", "1 hour", "23 hours".
export const blockedLeftText = (blockedUntil: string, now: number): string => {
  const minutes = Math.max(1, Math.ceil((new Date(blockedUntil).getTime() - now) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return `${hours} hour${hours === 1 ? "" : "s"}`;
};

// One asked-for bill, as the alarm and the "have I heard this one" check name it: the table's session and the
// time it asked, so a table that asks again later is a new bill to hear.
export const billKey = (s: { session_id: string; bill_requested_at: string }) => `bill:${s.session_id}:${s.bill_requested_at}`;

// "Bill asked for just now" / "Bill asked for 4 min ago" (formatElapsed already says "just now" for under a minute).
export const billAskedText = (askedAt: string, now: number): string => {
  const elapsed = formatElapsed(now - new Date(askedAt).getTime());
  return elapsed === "just now" ? "Bill asked for just now" : `Bill asked for ${elapsed} ago`;
};
