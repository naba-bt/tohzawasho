import { describe, expect, it } from "vitest";
import { buildDayWindow, type DaySpan } from "@/lib/day/window";
import { fillDailyRevenue, fillHourlyRevenue } from "@/lib/utils/analytics-dates";

// Bhutan is UTC+6, so 17:00 Bhutan is 11:00Z. Dates below are written in UTC instants.
const at = (iso: string) => new Date(iso);
const trackingFrom = at("2026-12-01T00:00:00Z");

// Mon 7 Dec 5 PM to Tue 8 Dec 3 AM (Bhutan) is one night: 11:00Z to 21:00Z. It is labelled 7 Dec.
const closed: DaySpan[] = [
  { openedAt: at("2026-12-01T00:00:00Z"), closedAt: at("2026-12-07T21:00:00Z"), label: "2026-12-07" },
];
const open: DaySpan = { openedAt: at("2026-12-07T21:00:00Z"), closedAt: null, label: "2026-12-08" };
const now = at("2026-12-08T09:00:00Z"); // Tue 8 Dec 3 PM Bhutan

describe("buildDayWindow", () => {
  it("today is the open day, from the hour it opened", () => {
    const w = buildDayWindow({ period: "daily", include_current: true }, { trackingFrom, closed, open }, now);
    expect(w.openDayOnly).toBe(true);
    expect(w.startDate).toEqual(open.openedAt);
    expect(w.includes(at("2026-12-07T20:00:00Z"))).toBe(false); // before the close
    expect(w.includes(at("2026-12-07T22:00:00Z"))).toBe(true);
  });

  it("a night past midnight stays with the day it began (week view)", () => {
    const w = buildDayWindow({ period: "weekly", include_current: true }, { trackingFrom, closed, open }, now);
    // 8 Dec 1 AM Bhutan = 7 Dec 19:00Z: inside the night labelled 7 Dec, though the clock says the 8th.
    expect(w.labelOf(at("2026-12-07T19:00:00Z"))).toBe("2026-12-07");
    expect(w.labelOf(at("2026-12-07T22:00:00Z"))).toBe("2026-12-08");
    expect(w.includes(at("2026-12-07T19:00:00Z"))).toBe(true);
  });

  it("a night that began before the range belongs to the earlier day and is left out", () => {
    // Custom range: only the 8th. The 1 AM payment on the 8th is the 7th's.
    const w = buildDayWindow({ start_date: "2026-12-08", end_date: "2026-12-08" }, { trackingFrom, closed, open }, now);
    expect(w.includes(at("2026-12-07T19:00:00Z"))).toBe(false);
    expect(w.includes(at("2026-12-07T22:00:00Z"))).toBe(true);
  });

  it("reads past the range's last midnight to finish a night labelled inside it", () => {
    const w = buildDayWindow({ start_date: "2026-12-07", end_date: "2026-12-07" }, { trackingFrom, closed, open }, now);
    expect(w.endDate.getTime()).toBeGreaterThanOrEqual(closed[0].closedAt!.getTime());
    expect(w.includes(at("2026-12-07T19:00:00Z"))).toBe(true);
  });

  it("keeps the chart to the period when a night runs past its last midnight", () => {
    const w = buildDayWindow({ start_date: "2026-12-07", end_date: "2026-12-07" }, { trackingFrom, closed, open }, now);
    expect(w.endDate.getTime()).toBeGreaterThan(w.periodEnd.getTime()); // the read runs on to finish the night
    expect(fillDailyRevenue(new Map(), w.startDate, w.periodEnd)).toHaveLength(1); // the chart does not gain 8 Dec
  });

  it("payments before day tracking began keep their calendar day", () => {
    const w = buildDayWindow({ start_date: "2026-11-30", end_date: "2026-11-30" }, { trackingFrom, closed, open }, now);
    expect(w.labelOf(at("2026-11-30T05:00:00Z"))).toBe("2026-11-30");
    expect(w.includes(at("2026-11-30T05:00:00Z"))).toBe(true);
  });
});

describe("fillHourlyRevenue from the day's start", () => {
  it("begins at the hour the day opened, across midnight", () => {
    const points = fillHourlyRevenue(new Map(), open.openedAt, now, now, true);
    expect(points[0].date).toBe("2026-12-08T03:00:00"); // 21:00Z = 3 AM Bhutan
    expect(points.at(-1)!.date).toBe("2026-12-08T15:00:00");
  });
});
