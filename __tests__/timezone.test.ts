import { describe, expect, it } from "vitest";
import {
  addZonedDays,
  endOfZonedDay,
  getZonedParts,
  parseZonedDate,
  startOfZonedDay,
  startOfZonedMonth,
  startOfZonedYear,
  zonedDayKey,
  zonedHour,
  zonedHourKey,
  zonedMonthKey,
  zonedTimeToUtc,
} from "@/lib/utils/timezone";

const iso = (date: Date) => date.toISOString();

// Bhutan is UTC+6 all year, so 10:22 UTC is 16:22 in Thimphu.
const WED_AFTERNOON = new Date("2026-10-21T10:22:00Z");

describe("getZonedParts (Asia/Thimphu)", () => {
  it("reads the wall clock in Bhutan time", () => {
    expect(getZonedParts(WED_AFTERNOON)).toEqual({
      year: 2026,
      month: 10,
      day: 21,
      hour: 16,
      minute: 22,
      second: 0,
      weekday: 3, // Wednesday
    });
  });

  it("rolls into the next Bhutan day at 18:00 UTC", () => {
    expect(zonedDayKey(new Date("2026-10-20T17:59:59Z"))).toBe("2026-10-20");
    expect(zonedDayKey(new Date("2026-10-20T18:00:00Z"))).toBe("2026-10-21");
    expect(zonedHour(new Date("2026-10-20T18:30:00Z"))).toBe(0);
  });
});

describe("keys", () => {
  it("builds day, hour and month keys in Bhutan time", () => {
    expect(zonedDayKey(WED_AFTERNOON)).toBe("2026-10-21");
    expect(zonedHourKey(WED_AFTERNOON)).toBe("2026-10-21T16:00:00");
    expect(zonedMonthKey(WED_AFTERNOON)).toBe("2026-10");
  });

  it("uses the Bhutan month when UTC is still in the previous month", () => {
    // 19:00 UTC on 30 Sep is 01:00 on 1 Oct in Thimphu.
    expect(zonedMonthKey(new Date("2026-09-30T19:00:00Z"))).toBe("2026-10");
  });
});

describe("day, month and year boundaries", () => {
  it("finds the start and end of the Bhutan day", () => {
    expect(iso(startOfZonedDay(WED_AFTERNOON))).toBe("2026-10-20T18:00:00.000Z");
    expect(iso(endOfZonedDay(WED_AFTERNOON))).toBe("2026-10-21T17:59:59.999Z");
  });

  it("adds days across month ends", () => {
    expect(iso(addZonedDays(WED_AFTERNOON, 1))).toBe("2026-10-22T10:22:00.000Z");
    expect(iso(addZonedDays(new Date("2026-10-31T10:00:00Z"), 1))).toBe(
      "2026-11-01T10:00:00.000Z",
    );
    expect(iso(addZonedDays(WED_AFTERNOON, -2))).toBe("2026-10-19T10:22:00.000Z");
  });

  it("finds the start of the Bhutan month and year", () => {
    expect(iso(startOfZonedMonth(WED_AFTERNOON))).toBe("2026-09-30T18:00:00.000Z");
    expect(iso(startOfZonedMonth(new Date("2026-10-31T19:00:00Z")))).toBe(
      "2026-10-31T18:00:00.000Z",
    );
    expect(iso(startOfZonedYear(WED_AFTERNOON))).toBe("2025-12-31T18:00:00.000Z");
    expect(iso(startOfZonedYear(new Date("2026-12-31T19:00:00Z")))).toBe(
      "2026-12-31T18:00:00.000Z",
    );
  });
});

describe("parseZonedDate", () => {
  it("reads a plain date as that day in Bhutan, not UTC midnight", () => {
    expect(iso(parseZonedDate("2026-10-15"))).toBe("2026-10-14T18:00:00.000Z");
  });

  it("leaves full timestamps as the instant they describe", () => {
    expect(iso(parseZonedDate("2026-10-15T08:00:00Z"))).toBe(
      "2026-10-15T08:00:00.000Z",
    );
  });
});

describe("zonedTimeToUtc", () => {
  it("round-trips instants", () => {
    for (const value of [
      "2026-01-01T00:00:00Z",
      "2026-10-21T10:22:33Z",
      "2026-12-31T23:59:59Z",
      "2028-02-29T12:00:00Z",
    ]) {
      const date = new Date(value);
      const p = getZonedParts(date);
      expect(zonedTimeToUtc(p).getTime()).toBe(date.getTime());
    }
  });
});

describe("other zones (daylight saving)", () => {
  const NEW_YORK = "America/New_York";

  it("uses the offset in force on that day", () => {
    expect(iso(startOfZonedDay(new Date("2026-07-01T12:00:00Z"), NEW_YORK))).toBe(
      "2026-07-01T04:00:00.000Z",
    ); // EDT, UTC-4
    expect(iso(startOfZonedDay(new Date("2026-01-15T12:00:00Z"), NEW_YORK))).toBe(
      "2026-01-15T05:00:00.000Z",
    ); // EST, UTC-5
  });

  it("handles the day the clocks change (8 March 2026)", () => {
    const day = new Date("2026-03-08T12:00:00Z");
    expect(iso(startOfZonedDay(day, NEW_YORK))).toBe("2026-03-08T05:00:00.000Z");
    expect(iso(endOfZonedDay(day, NEW_YORK))).toBe("2026-03-09T03:59:59.999Z");
  });
});
