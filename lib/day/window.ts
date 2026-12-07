// lib/day/window.ts
// The analytics by business day (docs/plans/business-day-close.md, 4.6). With the switch on, "today" is the open day and every
// other period sums business days, not clock days: a payment belongs to the day whose [opened_at, closed_at) holds it, the open day
// last, and a day is listed under the Bhutan date of its first payment. Payments from before day tracking began keep their
// calendar day, so nothing already recorded moves. Off, or before any day is closed, `resolveDayWindow` returns null and every read
// is exactly what it was.
import { dayCloseEnabled } from "@/lib/billing/switches";
import { pool } from "@/lib/db";
import { readOpenDay } from "@/lib/day/service";
import type { AnalyticsTimeRange } from "@/lib/types/order";
import { getDateRange } from "@/lib/utils/analytics-dates";
import { zonedDayKey } from "@/lib/utils/timezone";

export interface DaySpan {
  openedAt: Date;
  /** Null for the open day. */
  closedAt: Date | null;
  /** YYYY-MM-DD: the Bhutan date of the day's first payment. */
  label: string;
}

export interface DayWindow {
  /** Between these instants payments are read: `endDate` runs past the period's end when a night labelled inside it does. */
  startDate: Date;
  endDate: Date;
  /** The period's own end (the calendar end, or now for Today): what the chart and the "current period" run to. */
  periodEnd: Date;
  /** True for "Today": the open day, with its hourly chart starting at the hour the day opened. */
  openDayOnly: boolean;
  /** The label a payment is listed under. */
  labelOf(paidAt: Date): string;
  /** Whether a payment belongs to the period asked for. */
  includes(paidAt: Date): boolean;
}

/** The pure part: build the window from the days and the request (tested without a database). */
export function buildDayWindow(
  timeRange: AnalyticsTimeRange,
  input: { trackingFrom: Date; closed: DaySpan[]; open: DaySpan },
  now: Date = new Date(),
): DayWindow {
  const { trackingFrom, closed, open } = input;
  const spans = [...closed].sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime());
  spans.push(open);

  const labelOf = (paidAt: Date): string => {
    const t = paidAt.getTime();
    if (t < trackingFrom.getTime()) return zonedDayKey(paidAt);
    for (let i = spans.length - 1; i >= 0; i--) {
      if (t >= spans[i].openedAt.getTime()) return spans[i].label;
    }
    return zonedDayKey(paidAt);
  };

  if (timeRange.period === "daily" && !timeRange.start_date) {
    return {
      startDate: open.openedAt,
      endDate: new Date(Math.max(now.getTime(), open.openedAt.getTime())),
      periodEnd: new Date(Math.max(now.getTime(), open.openedAt.getTime())),
      openDayOnly: true,
      labelOf,
      includes: (paidAt) => paidAt.getTime() >= open.openedAt.getTime(),
    };
  }

  const calendar = getDateRange(timeRange, now);
  const firstLabel = zonedDayKey(calendar.startDate);
  const lastLabel = zonedDayKey(calendar.endDate);
  let endMs = calendar.endDate.getTime();
  for (const s of spans) {
    // A day labelled inside the range may run past its last midnight.
    if (s.label >= firstLabel && s.label <= lastLabel) endMs = Math.max(endMs, s.closedAt ? s.closedAt.getTime() : now.getTime());
  }
  return {
    startDate: calendar.startDate,
    endDate: new Date(endMs),
    periodEnd: calendar.endDate,
    openDayOnly: false,
    labelOf,
    includes: (paidAt) => {
      const label = labelOf(paidAt);
      return label >= firstLabel && label <= lastLabel;
    },
  };
}

/** The window for a request, or null when the business day is off (or the restaurant has no settings row to count from). */
export async function resolveDayWindow(businessId: string, timeRange: AnalyticsTimeRange, now: Date = new Date()): Promise<DayWindow | null> {
  if (!dayCloseEnabled()) return null;
  const settings = await pool.query<{ day_tracking_from: string }>(
    `SELECT day_tracking_from FROM public.business_settings WHERE business_id = $1`,
    [businessId],
  );
  if (!settings.rows[0]) return null;
  const open = await readOpenDay(pool, businessId);
  if (!open) return null;

  const calendar = getDateRange(timeRange, now);
  const lastLabel = zonedDayKey(calendar.endDate);
  // Closed days that end after the range starts and are not labelled after it end: every day that can hold a payment of the range.
  const { rows } = await pool.query<{ opened_at: string; closed_at: string; label: string }>(
    `SELECT opened_at, closed_at, to_char(label, 'YYYY-MM-DD') AS label
       FROM public.business_days
      WHERE business_id = $1 AND closed_at > $2 AND label <= $3::date
      ORDER BY opened_at`,
    [businessId, calendar.startDate.toISOString(), lastLabel],
  );
  return buildDayWindow(
    timeRange,
    {
      trackingFrom: new Date(settings.rows[0].day_tracking_from),
      closed: rows.map((r) => ({ openedAt: new Date(r.opened_at), closedAt: new Date(r.closed_at), label: r.label })),
      open: { openedAt: new Date(open.openedAt), closedAt: null, label: open.label },
    },
    now,
  );
}
