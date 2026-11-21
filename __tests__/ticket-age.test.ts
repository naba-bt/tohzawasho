import { describe, expect, it } from "vitest";
import { formatElapsed, readyText, waitingText } from "@/lib/utils/ticket-age";

const MIN = 60_000;
const NOW = Date.parse("2026-11-17T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("formatElapsed", () => {
  it("reads by size", () => {
    expect(formatElapsed(30_000)).toBe("just now");
    expect(formatElapsed(12 * MIN)).toBe("12 min");
    expect(formatElapsed(59 * MIN)).toBe("59 min");
    expect(formatElapsed(200 * MIN)).toBe("3 h 20 min");
    expect(formatElapsed(180 * MIN)).toBe("3 h");
    expect(formatElapsed((2 * 24 + 18) * 60 * MIN)).toBe("2 d 18 h");
    expect(formatElapsed(24 * 60 * MIN)).toBe("1 d");
  });

  it("never goes negative when the clocks differ a little", () => {
    expect(formatElapsed(-5 * MIN)).toBe("just now");
  });
});

describe("labels", () => {
  it("labels waiting and ready", () => {
    expect(waitingText(ago(12 * MIN), NOW)).toBe("Waiting 12 min");
    expect(readyText(ago(3 * MIN), NOW)).toBe("Ready 3 min ago");
    expect(readyText(ago(10_000), NOW)).toBe("Ready just now");
  });
});
