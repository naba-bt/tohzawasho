// The repeating alarm (plan 9.5 rule 5, section 10): a new order or request rings once when it arrives (the
// screen already does that), and again every 60 seconds until someone taps it, so a missed bell is not lost.
// A request rings at most 3 more times, then only its badge stays, so a flood of requests cannot keep the
// owner's phone ringing (section 7.5).
//
// This file only decides WHEN to ring. It holds no timers and plays no sound, so the rule can be tested with
// plain numbers; `useAlarm` runs the clock and plays the sounds.

export const ALARM_REPEAT_MS = 60_000;
export const REQUEST_MAX_REPEATS = 3;

export type AlarmKind = "order" | "request" | "call";
/** `until`: the moment it stops being worth a ring, for an item nobody has to answer. */
export type AlarmItem = { id: string; kind: AlarmKind; until?: number };
export type AlarmState = Map<string, { kind: AlarmKind; lastRang: number; repeats: number }>;

/**
 * One look at the items that are still waiting (not yet tapped). An item seen for the first time counts as
 * just rung: the screen rang for it when it arrived, or it was already there when the screen was opened.
 * Returns the next state and which sounds to play now, at most one of each kind however many items are due.
 * An item that is no longer waiting is forgotten, so tapping it (or answering it) stops its alarm for good.
 */
export function stepAlarm(
  state: AlarmState,
  waiting: AlarmItem[],
  now: number,
): { state: AlarmState; ring: AlarmKind[] } {
  const next: AlarmState = new Map();
  const ring = new Set<AlarmKind>();
  for (const item of waiting) {
    if (item.until !== undefined && now >= item.until) continue;
    const before = state.get(item.id) ?? { kind: item.kind, lastRang: now, repeats: 0 };
    // Only an order is chased until it is tapped; a request rings a few times and then only its badge stays.
    const spent = item.kind !== "order" && before.repeats >= REQUEST_MAX_REPEATS;
    if (!spent && now - before.lastRang >= ALARM_REPEAT_MS) {
      ring.add(item.kind);
      next.set(item.id, { kind: item.kind, lastRang: now, repeats: before.repeats + 1 });
    } else {
      next.set(item.id, before);
    }
  }
  return { state: next, ring: [...ring] };
}
