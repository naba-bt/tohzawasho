// The staff alert centre's parts that need no browser (plan "staff notifications", PR 2): which arrivals ring and which
// sound, the badge count, the shared live connection, and when sound counts as on.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem } from "@/lib/staff/attention";
import { KIND_LABEL, ageText, arrivals, badgeCount, bellList, latestReads, ringFor, watchPlan } from "@/lib/utils/attention";

const item = (id: string, kind: AttentionItem["kind"], table = "1"): AttentionItem => ({ id, kind, table, at: "2026-11-29T10:00:00.000Z" });

describe("what rings", () => {
  it("rings for nothing on the first read: what was waiting when the screen opened is shown, not rung", () => {
    expect(arrivals(null, [item("a", "first_order"), item("b", "new_order")])).toEqual([]);
  });

  it("rings for what arrived since the last read, by id, so a missed live signal still rings at the next read", () => {
    const known = new Set(["a"]);
    expect(arrivals(known, [item("a", "first_order"), item("b", "new_order")]).map((i) => i.id)).toEqual(["b"]);
    expect(arrivals(new Set(["a", "b"]), [item("a", "first_order"), item("b", "new_order")])).toEqual([]);
  });

  it("plays one sound per read: the request's when anything needs an answer, otherwise the order's", () => {
    expect(ringFor([])).toBeNull();
    expect(ringFor([item("b", "new_order")])).toBe("order");
    expect(ringFor([item("b", "new_order"), item("c", "large_order")])).toBe("request");
    expect(ringFor([item("d", "join")])).toBe("request");
  });
});

describe("a table calling a waiter", () => {
  const call = (id: string, state: "open" | "on_the_way", by: string | null = null): AttentionItem => ({ ...item(id, "waiter_call"), state, by });

  it("rings with its own sound, before a request or an order", () => {
    expect(ringFor([item("b", "new_order"), item("r", "first_order"), call("c", "open")])).toBe("call");
  });

  it("does not ring, and is not counted, once someone is on the way", () => {
    expect(ringFor([call("c", "on_the_way", "karma")])).toBeNull();
    expect(badgeCount([call("c", "on_the_way", "karma"), call("d", "open")], new Set())).toBe(1);
  });
});

describe("the restaurant's plan, watched by an open screen", () => {
  it("says so once when it is another one than before, and not for the first one or one that could not be read", () => {
    let changes = 0;
    const see = watchPlan(() => void (changes += 1));
    for (const plan of ["premium", "premium", null, undefined, "premium"]) see(plan);
    expect(changes).toBe(0);
    see("basic");
    see("basic");
    expect(changes).toBe(1);
    see(null); // then the same plan again: nothing changed in between
    see("basic");
    expect(changes).toBe(1);
    see("premium");
    expect(changes).toBe(2);
  });
});

describe("the number on the bell and the sidebar", () => {
  it("counts every request still waiting, and the new orders not seen yet", () => {
    const items = [item("r1", "first_order"), item("r2", "resume"), item("o1", "new_order"), item("o2", "new_order")];
    expect(badgeCount(items, new Set())).toBe(4);
    expect(badgeCount(items, new Set(["o1"]))).toBe(3);
    expect(badgeCount(items, new Set(["o1", "o2", "r1"]))).toBe(2); // a request counts until it is answered
    expect(badgeCount([], new Set())).toBe(0);
  });

  it("says how long ago, as the Requests cards do, and uses the cards' words", () => {
    const at = "2026-11-29T10:00:00.000Z";
    const t = new Date(at).getTime();
    expect(ageText(at, t + 30_000)).toBe("now");
    expect(ageText(at, t + 60_000)).toBe("1 min");
    expect(ageText(at, t + 12 * 60_000 + 5_000)).toBe("12 min");
    expect(KIND_LABEL).toEqual({
      first_order: "First order", large_order: "Large order", resume: "Continue the tab", join: "Wants to join",
      waiter_call: "Calling a waiter", new_order: "New order",
    });
  });
});

// A read whose answer the test hands back when it chooses.
function deferredReads() {
  const pending: Array<(value: AttentionItem[] | null) => void> = [];
  const read = () => new Promise<AttentionItem[] | null>((resolve) => pending.push(resolve));
  return { read, answer: (n: number, value: AttentionItem[] | null) => pending[n](value) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("reads that overlap (review of #147: a late, older answer)", () => {
  // The alert centre's own steps on each applied answer: what arrived rings, and becomes known.
  function centre() {
    let known: Set<string> | null = new Set(["R"]); // request R was already on screen
    let shown: string[] = ["R"];
    const rang: string[] = [];
    const apply = (next: AttentionItem[]) => {
      const ring = ringFor(arrivals(known, next));
      if (ring) rang.push(ring);
      known = new Set(next.map((i) => i.id));
      shown = next.map((i) => i.id);
    };
    return { apply, rang, shown: () => shown };
  }

  it("drops an older read that answers after a newer one: an answered request does not come back or ring again", async () => {
    const d = deferredReads();
    const c = centre();
    const reads = latestReads(d.read, c.apply);
    const a = reads.run(); // read A starts while R is waiting
    // ... R is answered, then read B starts
    const b = reads.run();
    d.answer(1, []); // B: nothing waiting
    await b;
    d.answer(0, [item("R", "first_order")]); // A comes back late, still with R
    await a;
    expect(c.shown()).toEqual([]);
    expect(c.rang).toEqual([]);
  });

  it("does not hide a new arrival when the older read answers last", async () => {
    const d = deferredReads();
    const c = centre();
    const reads = latestReads(d.read, c.apply);
    const a = reads.run();
    const b = reads.run();
    d.answer(1, [item("R", "first_order"), item("N", "new_order")]);
    await b;
    d.answer(0, [item("R", "first_order")]);
    await a;
    expect(c.shown()).toEqual(["R", "N"]);
    expect(c.rang).toEqual(["order"]);
  });

  it("applies answers that come back in order, and an older one when the newer read failed", async () => {
    const d = deferredReads();
    const applied: string[][] = [];
    const reads = latestReads(d.read, (next) => applied.push(next.map((i) => i.id)));
    const a = reads.run();
    const b = reads.run();
    d.answer(0, [item("x", "new_order")]);
    d.answer(1, [item("x", "new_order"), item("y", "new_order")]);
    await Promise.all([a, b]);
    expect(applied).toEqual([["x"], ["x", "y"]]);

    const c1 = reads.run();
    const c2 = reads.run();
    d.answer(3, null); // the newer read failed: it changes nothing
    d.answer(2, [item("z", "new_order")]);
    await Promise.all([c1, c2]);
    expect(applied.at(-1)).toEqual(["z"]);
  });

  it("applies nothing still on its way once stopped (the screen closed, or another person signed in)", async () => {
    const d = deferredReads();
    const applied: unknown[] = [];
    const reads = latestReads(d.read, (next) => applied.push(next));
    const a = reads.run();
    reads.stop();
    d.answer(0, [item("R", "first_order")]);
    await a;
    await reads.run(); // and starts no new read
    await settle();
    expect(applied).toEqual([]);
  });
});

describe("the bell's list (review of #147: more than it shows)", () => {
  const orders = (n: number, from = 1) => Array.from({ length: n }, (_, i) => item(`o${from + i}`, "new_order"));

  it("shows the newest eight; only those count as seen, so the ninth stays on the badge", () => {
    const items = orders(9);
    const { shown, more } = bellList(items);
    expect(shown.map((i) => i.id)).toEqual(["o9", "o8", "o7", "o6", "o5", "o4", "o3", "o2"]);
    expect(more).toBe(1);
    expect(badgeCount(items, new Set(shown.map((i) => i.id)))).toBe(1);
  });

  it("with requests among the rows, the orders pushed out of the list stay counted", () => {
    const items = [...orders(4), item("r1", "first_order"), item("r2", "join"), item("r3", "large_order"), ...orders(3, 5)];
    const { shown, more } = bellList(items);
    expect(shown).toHaveLength(8);
    expect(more).toBe(2); // o1 and o2
    const seen = new Set(shown.filter((i) => i.kind === "new_order").map((i) => i.id));
    expect(badgeCount(items, seen)).toBe(3 + 2); // the three requests, and o1, o2
  });

  it("leaves out a call someone is already on the way to (it is on the Calls strip), and does not count it as more", () => {
    const onTheWay: AttentionItem = { ...item("c1", "waiter_call"), state: "on_the_way", by: "waiter1" };
    const open: AttentionItem = { ...item("c2", "waiter_call"), state: "open", by: null };
    const { shown, more } = bellList([...orders(8), onTheWay, open]);
    expect(shown.map((i) => i.id)).toEqual(["c2", "o8", "o7", "o6", "o5", "o4", "o3", "o2"]);
    expect(more).toBe(1); // o1 only
  });

  it("shows everything, and nothing more, when it fits", () => {
    expect(bellList(orders(3))).toEqual({ shown: orders(3).reverse(), more: 0 });
    expect(bellList([])).toEqual({ shown: [], more: 0 });
  });
});

// A stand-in for the browser's EventSource that the test can drive.
class FakeEventSource {
  static opened: FakeEventSource[] = [];
  closed = false;
  private handlers = new Map<string, Array<(e: { data: string }) => void>>();
  constructor(public url: string) {
    FakeEventSource.opened.push(this);
  }
  addEventListener(type: string, fn: (e: { data: string }) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  close() {
    this.closed = true;
  }
  fire(type: string, data = "{}") {
    for (const fn of this.handlers.get(type) ?? []) fn({ data });
  }
}

describe("one live connection per tab", () => {
  beforeEach(() => {
    vi.resetModules();
    FakeEventSource.opened = [];
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("EventSource", FakeEventSource);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is opened once for every listener of the tab, and closed with the last one", async () => {
    const { subscribeStaffStream } = await import("@/lib/client/staff-stream");
    const a: string[] = [];
    const b: string[] = [];
    const offA = subscribeStaffStream((e) => a.push(e.type));
    const offB = subscribeStaffStream((e) => b.push(e.type));
    expect(FakeEventSource.opened).toHaveLength(1);
    expect(FakeEventSource.opened[0].url).toBe("/api/orders/stream");
    FakeEventSource.opened[0].fire("insert", '{"id":"o1"}');
    FakeEventSource.opened[0].fire("sessions");
    expect(a).toEqual(["insert", "sessions"]);
    expect(b).toEqual(["insert", "sessions"]);
    offA();
    expect(FakeEventSource.opened[0].closed).toBe(false);
    offB();
    expect(FakeEventSource.opened[0].closed).toBe(true);
    subscribeStaffStream(() => {});
    expect(FakeEventSource.opened).toHaveLength(2);
  });

  it("turns the stream coming back after a drop into 'read again', and passes the server's own resync on", async () => {
    const { subscribeStaffStream } = await import("@/lib/client/staff-stream");
    const heard: string[] = [];
    subscribeStaffStream((e) => heard.push(e.type));
    const es = FakeEventSource.opened[0];
    es.fire("connected"); // the first: the stream opening
    expect(heard).toEqual([]);
    es.fire("connected"); // EventSource reconnected after a drop
    es.fire("resync"); // the server's database listener came back
    expect(heard).toEqual(["resync", "resync"]);
  });
});

// A stand-in for the browser's AudioContext: starts suspended, resumes when asked.
class FakeAudioContext {
  static made = 0;
  state: "suspended" | "running" | "interrupted" | "closed" = "suspended";
  currentTime = 0;
  destination = {};
  onstatechange: (() => void) | null = null;
  constructor() {
    FakeAudioContext.made++;
  }
  resume() {
    this.state = "running";
    this.onstatechange?.();
    return Promise.resolve();
  }
  createDynamicsCompressor() {
    return { connect: () => {} };
  }
  createGain() {
    return { gain: { value: 1, setValueAtTime: () => {}, linearRampToValueAtTime: () => {} }, connect: () => {} };
  }
  createOscillator() {
    return { type: "sine", frequency: { setValueAtTime: () => {} }, connect: () => {}, start: () => {}, stop: () => {} };
  }
}

describe("whether sound is on", () => {
  beforeEach(() => {
    vi.resetModules();
    FakeAudioContext.made = 0;
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("navigator", { userActivation: { hasBeenActive: false } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is off, and makes no audio at all, until the person has touched the page", async () => {
    const sound = await import("@/lib/utils/notification-sound");
    expect(sound.getSoundState()).toBe("off");
    sound.playNewOrderSound();
    expect(FakeAudioContext.made).toBe(0);
  });

  it("is on after the first tap, and says so to whoever watches", async () => {
    const sound = await import("@/lib/utils/notification-sound");
    const states: string[] = [];
    sound.onSoundStateChange((s) => states.push(s));
    sound.unlockSound();
    await Promise.resolve();
    expect(sound.getSoundState()).toBe("on");
    expect(states).toContain("on");
    expect(FakeAudioContext.made).toBe(1);
    sound.unlockSound(); // again: the same context
    expect(FakeAudioContext.made).toBe(1);
  });

  it("can start without a new tap when the person touched this tab earlier (sticky activation)", async () => {
    vi.stubGlobal("navigator", { userActivation: { hasBeenActive: true } });
    const sound = await import("@/lib/utils/notification-sound");
    sound.playRequestSound();
    await Promise.resolve();
    expect(FakeAudioContext.made).toBe(1);
    expect(sound.getSoundState()).toBe("on");
  });

  it("turns sound on at the CLICK, not when the finger goes down (a layout shift then would lose the tap)", async () => {
    const listened: string[] = [];
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: (type: string) => listened.push(type),
      removeEventListener: () => {},
    });
    const sound = await import("@/lib/utils/notification-sound");
    const stop = sound.installSoundUnlock();
    expect(listened).toContain("click");
    expect(listened).toContain("keydown");
    expect(listened).not.toContain("pointerdown");
    stop();
  });

  it("asks an iPhone to play even with the ringer switch on silent", async () => {
    const session: { type?: string } = {};
    vi.stubGlobal("navigator", { userActivation: { hasBeenActive: false }, audioSession: session });
    const sound = await import("@/lib/utils/notification-sound");
    sound.unlockSound();
    expect(session.type).toBe("playback");
  });
});
