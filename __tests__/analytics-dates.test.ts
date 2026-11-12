import { describe, expect, it } from "vitest";
import {
  fillDailyRevenue,
  fillHourlyRevenue,
  fillMonthlyRevenue,
  getDateRange,
  revenueBucketKey,
} from "@/lib/utils/analytics-dates";

const iso = (date: Date) => date.toISOString();

// Wednesday 21 Oct 2026, 16:22 in Thimphu (UTC+6).
const NOW = new Date("2026-10-21T10:22:00Z");

describe("getDateRange", () => {
  it("daily is today in Bhutan time", () => {
    const { startDate, endDate } = getDateRange({ period: "daily" }, NOW);
    expect(iso(startDate)).toBe("2026-10-20T18:00:00.000Z");
    expect(iso(endDate)).toBe("2026-10-21T17:59:59.999Z");
  });

  it("does not start the new day at UTC midnight", () => {
    // 00:05 on 21 Oct in Thimphu is still 20 Oct in UTC.
    const justAfterMidnight = new Date("2026-10-20T18:05:00Z");
    expect(
      iso(getDateRange({ period: "daily" }, justAfterMidnight).startDate),
    ).toBe("2026-10-20T18:00:00.000Z");

    // 23:55 on 20 Oct in Thimphu belongs to 20 Oct, not 21 Oct.
    const justBeforeMidnight = new Date("2026-10-20T17:55:00Z");
    expect(
      iso(getDateRange({ period: "daily" }, justBeforeMidnight).startDate),
    ).toBe("2026-10-19T18:00:00.000Z");
  });

  it("falls back to today when no period is given", () => {
    expect(getDateRange({}, NOW)).toEqual(getDateRange({ period: "daily" }, NOW));
  });

  it("weekly runs Monday to Sunday", () => {
    const { startDate, endDate } = getDateRange({ period: "weekly" }, NOW);
    expect(iso(startDate)).toBe("2026-10-18T18:00:00.000Z"); // Mon 19 Oct 00:00
    expect(iso(endDate)).toBe("2026-10-25T17:59:59.999Z"); // Sun 25 Oct 23:59
  });

  it("weekly starts the same Monday on a Sunday and on a Monday", () => {
    const sunday = new Date("2026-10-25T10:00:00Z");
    const monday = new Date("2026-10-19T02:00:00Z"); // Mon 08:00 in Thimphu
    expect(iso(getDateRange({ period: "weekly" }, sunday).startDate)).toBe(
      "2026-10-18T18:00:00.000Z",
    );
    expect(iso(getDateRange({ period: "weekly" }, monday).startDate)).toBe(
      "2026-10-18T18:00:00.000Z",
    );
  });

  it("monthly and yearly start at the first of the month / year", () => {
    expect(iso(getDateRange({ period: "monthly" }, NOW).startDate)).toBe(
      "2026-09-30T18:00:00.000Z",
    );
    expect(iso(getDateRange({ period: "yearly" }, NOW).startDate)).toBe(
      "2025-12-31T18:00:00.000Z",
    );
    expect(iso(getDateRange({ period: "monthly" }, NOW).endDate)).toBe(
      "2026-10-21T17:59:59.999Z",
    );
  });

  it("custom ranges cover whole Bhutan days, both ends inclusive", () => {
    const { startDate, endDate } = getDateRange(
      { period: "custom", start_date: "2026-10-10", end_date: "2026-10-15" },
      NOW,
    );
    expect(iso(startDate)).toBe("2026-10-09T18:00:00.000Z");
    expect(iso(endDate)).toBe("2026-10-15T17:59:59.999Z");
  });
});

describe("revenueBucketKey", () => {
  const paid = new Date("2026-10-21T10:22:00Z"); // 16:22 in Thimphu

  it("buckets by hour, day or month in Bhutan time", () => {
    expect(revenueBucketKey(paid, "daily")).toBe("2026-10-21T16:00:00");
    expect(revenueBucketKey(paid, "weekly")).toBe("2026-10-21");
    expect(revenueBucketKey(paid, "monthly")).toBe("2026-10-21");
    expect(revenueBucketKey(paid, "custom")).toBe("2026-10-21");
    expect(revenueBucketKey(paid, undefined)).toBe("2026-10-21");
    expect(revenueBucketKey(paid, "yearly")).toBe("2026-10");
  });

  it("puts an after-midnight Bhutan payment on the new day", () => {
    const lateNight = new Date("2026-10-20T19:00:00Z"); // 01:00 on 21 Oct
    expect(revenueBucketKey(lateNight, "daily")).toBe("2026-10-21T01:00:00");
    expect(revenueBucketKey(lateNight, "weekly")).toBe("2026-10-21");
  });
});

describe("fillHourlyRevenue", () => {
  const { startDate, endDate } = getDateRange({ period: "daily" }, NOW);

  it("lists every hour from midnight to now, with no future hours", () => {
    const points = fillHourlyRevenue(new Map(), startDate, endDate, NOW);
    expect(points).toHaveLength(17); // 00:00 .. 16:00
    expect(points[0].date).toBe("2026-10-21T00:00:00");
    expect(points.at(-1)?.date).toBe("2026-10-21T16:00:00");
    expect(points.every((p) => p.revenue === 0 && p.orders === 0)).toBe(true);
  });

  it("places revenue in the right Bhutan hour", () => {
    const map = new Map([["2026-10-21T16:00:00", { revenue: 57.5, orders: 1 }]]);
    const points = fillHourlyRevenue(map, startDate, endDate, NOW);
    expect(points.at(-1)).toEqual({
      date: "2026-10-21T16:00:00",
      revenue: 57.5,
      orders: 1,
    });
    expect(points.filter((p) => p.revenue > 0)).toHaveLength(1);
  });
});

describe("fillDailyRevenue", () => {
  it("lists each day of the week", () => {
    const { startDate, endDate } = getDateRange({ period: "weekly" }, NOW);
    const map = new Map([["2026-10-21", { revenue: 100, orders: 2 }]]);
    const points = fillDailyRevenue(map, startDate, endDate);
    expect(points.map((p) => p.date)).toEqual([
      "2026-10-19",
      "2026-10-20",
      "2026-10-21",
      "2026-10-22",
      "2026-10-23",
      "2026-10-24",
      "2026-10-25",
    ]);
    expect(points[2]).toEqual({ date: "2026-10-21", revenue: 100, orders: 2 });
  });
});

describe("fillMonthlyRevenue", () => {
  it("shows October's revenue (regression: the key used to be 2026-010)", () => {
    const { startDate, endDate } = getDateRange({ period: "yearly" }, NOW);
    const map = new Map([["2026-10", { revenue: 805, orders: 9 }]]);
    const points = fillMonthlyRevenue(map, startDate, endDate);
    expect(points).toHaveLength(10); // Jan .. Oct
    expect(points[0].date).toBe("2026-01-01");
    expect(points[9]).toEqual({ date: "2026-10-01", revenue: 805, orders: 9 });
  });

  it("matches every month, including October to December", () => {
    const start = new Date("2025-12-31T18:00:00Z"); // 1 Jan 2026
    const end = new Date("2026-12-31T10:00:00Z");
    const map = new Map(
      Array.from({ length: 12 }, (_, i) => [
        `2026-${String(i + 1).padStart(2, "0")}`,
        { revenue: i + 1, orders: 1 },
      ]),
    );
    const points = fillMonthlyRevenue(map, start, end);
    expect(points.map((p) => p.revenue)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
  });

  it("rolls over the year", () => {
    const points = fillMonthlyRevenue(
      new Map(),
      new Date("2025-11-15T06:00:00Z"),
      new Date("2026-02-10T06:00:00Z"),
    );
    expect(points.map((p) => p.date)).toEqual([
      "2025-11-01",
      "2025-12-01",
      "2026-01-01",
      "2026-02-01",
    ]);
  });
});
