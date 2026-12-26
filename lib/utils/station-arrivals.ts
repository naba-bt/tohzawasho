// What is new on a station's board: the portions that arrived while the screen was open and nobody has looked at yet.
// They carry a small red badge on their own card ("New", or "+2 new" on a card that was already there and grew), in
// place of a bar across the top that came back with every order and had to be tapped away.
//
// A card grows in two ways, and both count: another order of the same dish is a new line, and staff changing an order
// raise the quantity of the line it already has. A dish that was there when the screen opened, or that was put back in New
// (dragged back, or an Undo), is not new. Plain data in and out, so the rule is tested without a screen.

import type { QueueLine } from "@/lib/utils/station-queue";

/** The badge leaves by itself after this long: the dish is no longer news, and its own timer says how long it has waited. */
export const JUST_IN_MS = 3 * 60_000;

/** The lines with something new: how many of their portions, and when this screen last saw one arrive. */
export type Arrivals = ReadonlyMap<string, { at: number; quantity: number }>;

type Line = Pick<QueueLine, "id" | "status" | "quantity">;

/** What one read of the queue leaves to compare the next one with: every line's quantity. */
export const quantitiesOf = (lines: Line[]): ReadonlyMap<string, number> => new Map(lines.map((l) => [l.id, l.quantity]));

/** Whether a waiting line is new, or has more portions, since the last read. The first read (null) only records. */
export const hasArrived = (known: ReadonlyMap<string, number> | null, line: Line): boolean =>
  known !== null && line.status === "pending" && line.quantity > (known.get(line.id) ?? 0);

/** The arrivals after one read. A line that was started or cancelled, or whose last arrival is JUST_IN_MS old, drops out. */
export function nextArrivals(before: Arrivals, known: ReadonlyMap<string, number> | null, lines: Line[], now: number): Arrivals {
  const next = new Map<string, { at: number; quantity: number }>();
  for (const line of lines) {
    if (line.status !== "pending") continue;
    const had = before.get(line.id);
    // Portions taken off again are the newest ones, so they come off what is new first.
    const change = known === null ? 0 : line.quantity - (known.get(line.id) ?? 0);
    const quantity = Math.min(line.quantity, (had?.quantity ?? 0) + change);
    const at = change > 0 ? now : (had?.at ?? 0);
    if (quantity > 0 && now - at < JUST_IN_MS) next.set(line.id, { at, quantity });
  }
  return next;
}

/** The arrivals still new at this moment. The screen asks on its own clock, so a badge ends on time also when no read gets through. */
export function withoutExpired(before: Arrivals, now: number): Arrivals {
  const next = new Map([...before].filter(([, { at }]) => now - at < JUST_IN_MS));
  return next.size === before.size ? before : next;
}

/** The arrivals without the lines someone has now looked at (their card was tapped). */
export function withoutArrivals(before: Arrivals, lines: Line[]): Arrivals {
  if (!lines.some((l) => before.has(l.id))) return before;
  const next = new Map(before);
  for (const l of lines) next.delete(l.id);
  return next;
}

/** A card's badge: "New" when everything on it just arrived, "+2 new" when 2 portions joined a dish already waiting. */
export function newBadge(lines: Line[], arrivals: Arrivals): string | null {
  const fresh = lines.reduce((n, l) => n + (arrivals.get(l.id)?.quantity ?? 0), 0);
  if (fresh === 0) return null;
  return fresh >= lines.reduce((n, l) => n + l.quantity, 0) ? "New" : `+${fresh} new`;
}

/** A new card's place on the screen, in pixels from the top of the window. */
export type Placed = { key: string; top: number; bottom: number };

/**
 * The new card the "2 new" button brings up: the next one after the card it showed last that is not already in view, then
 * from the top again. It goes on from the last card and not from the place on the screen, because a bulk card can be taller
 * than the column and then never is wholly in view.
 */
export function nextToShow(cards: Placed[], view: { top: number; bottom: number }, last: string | null): Placed | null {
  const from = cards.findIndex((c) => c.key === last) + 1;
  const inTurn = [...cards.slice(from), ...cards.slice(0, from)];
  // A pixel of slack: the browser places cards at fractions of one.
  return inTurn.find((c) => c.top < view.top - 1 || c.bottom > view.bottom + 1) ?? inTurn[0] ?? null;
}
