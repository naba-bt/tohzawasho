import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIRST_RETRY_MS, MAX_RETRY_MS, openReopeningSource } from "@/lib/client/reopening-source";
import { subscribeStaffStream } from "@/lib/client/staff-stream";

class FakeSource {
  static made: FakeSource[] = [];
  readyState = 0;
  private listeners: Record<string, Array<(event: unknown) => void>> = {};
  constructor(readonly url: string) {
    FakeSource.made.push(this);
  }
  addEventListener(type: string, fn: (event: unknown) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  emit(type: string) {
    for (const fn of this.listeners[type] ?? []) fn({ data: "" });
  }
  close() {
    this.readyState = 2;
  }
  /** What the browser does on an HTTP error answer. */
  fail() {
    this.readyState = 2;
    this.emit("error");
  }
}
const latest = () => FakeSource.made[FakeSource.made.length - 1];

beforeEach(() => {
  FakeSource.made = [];
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal("window", globalThis);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a stream the browser gave up on", () => {
  it("is opened again, with its listeners", () => {
    const attach = vi.fn();
    openReopeningSource("/stream", attach);
    latest().fail();
    vi.advanceTimersByTime(FIRST_RETRY_MS);
    expect(FakeSource.made).toHaveLength(2);
    expect(attach).toHaveBeenLastCalledWith(latest());
  });

  it("is left alone while the browser is reconnecting by itself", () => {
    openReopeningSource("/stream", () => {});
    latest().emit("error");
    vi.advanceTimersByTime(MAX_RETRY_MS);
    expect(FakeSource.made).toHaveLength(1);
  });

  it("waits longer each time, up to the limit, and starts over once connected", () => {
    openReopeningSource("/stream", () => {});
    for (const wait of [1_000, 2_000, 4_000, 8_000, 16_000, MAX_RETRY_MS, MAX_RETRY_MS]) {
      const count = FakeSource.made.length;
      latest().fail();
      vi.advanceTimersByTime(wait - 1);
      expect(FakeSource.made).toHaveLength(count);
      vi.advanceTimersByTime(1);
      expect(FakeSource.made).toHaveLength(count + 1);
    }
    latest().emit("open");
    latest().fail();
    vi.advanceTimersByTime(FIRST_RETRY_MS);
    expect(FakeSource.made).toHaveLength(9);
  });

  it("stays closed once the caller closes it, even with a retry waiting", () => {
    const stream = openReopeningSource("/stream", () => {});
    latest().fail();
    stream.close();
    vi.advanceTimersByTime(MAX_RETRY_MS);
    expect(FakeSource.made).toHaveLength(1);
  });
});

describe("the staff stream", () => {
  it.each([
    ["after it had connected", true],
    ["when the very first request failed", false],
  ])("tells screens to read again %s", (_name, connectedFirst) => {
    const seen: string[] = [];
    const stop = subscribeStaffStream((event) => seen.push(event.type));
    if (connectedFirst) latest().emit("connected");
    latest().fail();
    vi.advanceTimersByTime(FIRST_RETRY_MS);
    latest().emit("connected");
    expect(seen).toEqual(["resync"]);
    stop();
  });
});
