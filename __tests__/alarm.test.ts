import { describe, expect, it } from "vitest";
import {
  ALARM_REPEAT_MS,
  REQUEST_MAX_REPEATS,
  stepAlarm,
  type AlarmItem,
  type AlarmState,
} from "@/lib/utils/alarm";

// The repeating alarm's rule (plan 9.5 rule 5): ring again every 60 seconds until tapped; a request at most 3
// more times. Pure numbers in, sounds out: no clock, no audio.

const order = (id: string): AlarmItem => ({ id, kind: "order" });
const request = (id: string): AlarmItem => ({ id, kind: "request" });
const T0 = 1_000_000;

// Runs the alarm once a second for `seconds`, with the same items waiting, and counts the rings.
function ringsOver(items: AlarmItem[], seconds: number, from: AlarmState = new Map(), start = T0) {
  let state = from;
  const rings: Record<string, number> = { order: 0, request: 0 };
  for (let s = 0; s <= seconds; s++) {
    const step = stepAlarm(state, items, start + s * 1000);
    state = step.state;
    for (const kind of step.ring) rings[kind]++;
  }
  return { rings, state };
}

describe("the repeating alarm", () => {
  it("does not ring for an item the first time it is seen: the screen rang for it, or it was already there", () => {
    const first = stepAlarm(new Map(), [order("a")], T0);
    expect(first.ring).toEqual([]);
    expect(first.state.get("a")).toEqual({ kind: "order", lastRang: T0, repeats: 0 });
  });

  it("rings again after 60 seconds and then every 60 seconds while the order is waiting", () => {
    expect(ringsOver([order("a")], 59).rings.order).toBe(0);
    expect(ringsOver([order("a")], 60).rings.order).toBe(1);
    expect(ringsOver([order("a")], 61 + 60).rings.order).toBe(2);
    expect(ringsOver([order("a")], 10 * 60).rings.order).toBe(10);
  });

  it("rings a request at most 3 more times, then stays silent for good", () => {
    const { rings } = ringsOver([request("r")], 60 * 60);
    expect(rings.request).toBe(REQUEST_MAX_REPEATS);
  });

  it("rings one sound per kind however many items are due at once", () => {
    const items = [order("a"), order("b"), request("r")];
    const first = stepAlarm(new Map(), items, T0);
    const due = stepAlarm(first.state, items, T0 + ALARM_REPEAT_MS);
    expect([...due.ring].sort()).toEqual(["order", "request"]);
  });

  it("stops for an item that is no longer waiting (tapped, started or answered), and starts over if it returns", () => {
    const first = stepAlarm(new Map(), [order("a")], T0);
    const gone = stepAlarm(first.state, [], T0 + 30_000);
    expect(gone.state.size).toBe(0);
    // it comes back 50 seconds later: counted as new, so no ring until 60 seconds after that
    const back = stepAlarm(gone.state, [order("a")], T0 + 80_000);
    expect(back.ring).toEqual([]);
    expect(stepAlarm(back.state, [order("a")], T0 + 80_000 + 59_000).ring).toEqual([]);
    expect(stepAlarm(back.state, [order("a")], T0 + 80_000 + 60_000).ring).toEqual(["order"]);
  });

  it("times each item on its own: a newer one does not delay the older one", () => {
    let state = stepAlarm(new Map(), [order("old")], T0).state;
    state = stepAlarm(state, [order("old"), order("new")], T0 + 40_000).state;
    const at60 = stepAlarm(state, [order("old"), order("new")], T0 + 60_000);
    expect(at60.ring).toEqual(["order"]);
    expect(at60.state.get("old")?.repeats).toBe(1);
    expect(at60.state.get("new")?.repeats).toBe(0);
  });

  it("stops at an item's own end, also when it is still on the list: a new dish rings again twice in its 3 minutes", () => {
    const dish = { ...order("a"), until: T0 + 180_000 };
    let state = stepAlarm(new Map(), [dish], T0).state;
    const rang: number[] = [];
    for (let s = 5; s <= 600; s += 5) {
      const step = stepAlarm(state, [dish], T0 + s * 1000);
      state = step.state;
      if (step.ring.length > 0) rang.push(s);
    }
    expect(rang).toEqual([60, 120]);
  });

  it("rings once, not many times, when the screen was asleep for a long while", () => {
    const first = stepAlarm(new Map(), [order("a")], T0);
    const woke = stepAlarm(first.state, [order("a")], T0 + 20 * 60_000);
    expect(woke.ring).toEqual(["order"]);
    expect(woke.state.get("a")?.repeats).toBe(1);
  });
});
