import { describe, expect, it } from "vitest";
import { PRESS_STAMP, UNDO_GRACE_MS, UNDO_MS, UNDO_SERVER_SECONDS } from "@/lib/utils/undo-window";

// The window an Undo is accepted for (audit F11, issue #117), and the shape of the press stamp the server accepts back.

describe("the undo window", () => {
  it("is what the screen offers plus a grace period for the request to travel", () => {
    expect(UNDO_MS).toBe(10_000);
    expect(UNDO_GRACE_MS).toBeGreaterThan(0);
    expect(UNDO_SERVER_SECONDS).toBe((UNDO_MS + UNDO_GRACE_MS) / 1000);
    expect(UNDO_SERVER_SECONDS * 1000).toBeGreaterThan(UNDO_MS); // never shorter than the button
  });
});

describe("the press stamp", () => {
  it("accepts a Postgres timestamp as text, with and without fractions or minutes in the zone", () => {
    for (const ok of [
      "2026-11-25 12:34:56.123456+00",
      "2026-11-25 12:34:56+06",
      "2026-11-25 12:34:56.5+06:00",
      "2026-11-25T12:34:56.123Z",
      "2026-11-25 12:34:56.123456-0530",
    ]) {
      expect(PRESS_STAMP.test(ok), ok).toBe(true);
    }
  });

  it("refuses anything else, so only a real timestamp reaches the query", () => {
    for (const bad of ["", "now", "2026-11-25", "2026-11-25 12:34:56", "2026-11-25 12:34:56.1234567+00", "'; DROP TABLE orders; --", "2026-11-25 12:34:56+00 extra", "12345"]) {
      expect(PRESS_STAMP.test(bad), bad).toBe(false);
    }
  });
});
