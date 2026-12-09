import { describe, expect, it } from "vitest";
import { hoursOpen } from "@/components/dashboard/format";

describe("hoursOpen", () => {
  const opened = "2026-12-06T12:00:00.000Z";
  it("counts whole hours", () => {
    expect(hoursOpen(opened, Date.parse("2026-12-06T12:59:59Z"))).toBe(0);
    expect(hoursOpen(opened, Date.parse("2026-12-07T19:00:00Z"))).toBe(31);
  });
  it("never goes negative", () => {
    expect(hoursOpen(opened, Date.parse("2026-12-06T11:00:00Z"))).toBe(0);
  });
});
