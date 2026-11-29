// The staff alert centre's parts that need no browser (plan "staff notifications", PR 2): which arrivals ring and which
// sound, the badge count, the shared live connection, and when sound counts as on.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem } from "@/lib/staff/attention";
import { KIND_LABEL, ageText, arrivals, badgeCount, ringFor } from "@/lib/utils/attention";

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
