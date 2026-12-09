import { APP_TIME_ZONE } from "@/lib/utils/timezone";
import type { LoadedAnalytics, DateRange, TimePeriod } from "./types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Nu. 1,250", or "Nu. 1,250.50" when there are paisa. */
export function formatCurrency(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const whole = Number.isInteger(rounded);
  return (
    "Nu. " +
    new Intl.NumberFormat("en-IN", {
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: whole ? 0 : 2,
    }).format(rounded)
  );
}

export function formatWholeNumber(value: number): string {
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.round(value));
}

/** A moment as the restaurant's calendar day: "3 Dec 2026". */
export function formatCalendarDay(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: APP_TIME_ZONE, day: "numeric", month: "short", year: "numeric" }).format(
    new Date(iso),
  );
}

export function formatHour12(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  if (h === 0) return "12 AM";
  if (h === 12) return "12 PM";
  return h < 12 ? `${h} AM` : `${h - 12} PM`;
}

/**
 * Chart bucket keys come from the server as plain Bhutan-time strings ("2026-11-24",
 * "2026-11-24T09:00:00", "2026-11-01"). They are read as text, never through `new Date`, so the browser's
 * own time zone cannot shift a bar to the wrong day or hour.
 */
export function parseKey(key: string) {
  const [datePart, timePart = ""] = key.split("T");
  const [year, month, day] = datePart.split("-").map(Number);
  const hour = timePart ? Number(timePart.slice(0, 2)) : 0;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return { year, month, day, hour, weekday };
}

/** "24 Nov 2026" */
export function formatDay(key: string): string {
  const { year, month, day } = parseKey(key);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

function formatDayShort(key: string): string {
  const { month, day } = parseKey(key);
  return `${day} ${MONTHS[month - 1]}`;
}

/** "23 Nov to 29 Nov 2026", or with both years when the range crosses a year. */
export function formatRange(startKey: string, endKey: string): string {
  const a = parseKey(startKey);
  const b = parseKey(endKey);
  if (startKey.slice(0, 10) === endKey.slice(0, 10)) return formatDay(endKey);
  return a.year === b.year
    ? `${formatDayShort(startKey)} to ${formatDay(endKey)}`
    : `${formatDay(startKey)} to ${formatDay(endKey)}`;
}

/** Short x-axis label for one chart bucket. */
export function chartLabel(key: string, period: TimePeriod): string {
  const p = parseKey(key);
  if (period === "daily") return formatHour12(p.hour);
  if (period === "yearly") return MONTHS[p.month - 1];
  if (period === "weekly") return `${WEEKDAYS[p.weekday]} ${p.day}`;
  return `${p.day} ${MONTHS[p.month - 1]}`;
}

/** Longer label for the tooltip and screen readers. */
export function chartLabelLong(key: string, period: TimePeriod): string {
  const p = parseKey(key);
  if (period === "daily") return `${formatHour12(p.hour)} to ${formatHour12(p.hour + 1)}`;
  if (period === "yearly") return `${MONTHS[p.month - 1]} ${p.year}`;
  return `${WEEKDAYS[p.weekday]} ${formatDay(key)}`;
}

export const PERIOD_NAME: Record<Exclude<TimePeriod, "custom">, string> = {
  daily: "Today",
  weekly: "This week",
  monthly: "This month",
  yearly: "This year",
};

function pointKeys(data: LoadedAnalytics): { first: string; last: string } | null {
  const points = data.revenue.daily_revenue;
  if (!points || points.length === 0) return null;
  return { first: points[0].date, last: points[points.length - 1].date };
}

/** Short name of the period the data was loaded for ("Today", "This week", "1 Nov to 7 Nov 2026"). */
export function periodName(period: TimePeriod, range: DateRange | null): string {
  if (period === "custom") return range ? formatRange(range.start, range.end) : "Custom range";
  return PERIOD_NAME[period];
}

/** Summary line with real dates: "Today, 24 Nov 2026". Built from the loaded data's own buckets. */
export function describeLoaded(data: LoadedAnalytics): string {
  const name = periodName(data.period, data.range);
  if (data.period === "custom") return name;
  const keys = pointKeys(data);
  if (!keys) return name;
  if (data.period === "daily") return `${name}, ${formatDay(keys.last)}`;
  if (data.period === "yearly") return `${name}, ${parseKey(keys.last).year}`;
  return `${name}, ${formatRange(keys.first, keys.last)}`;
}

/** Whole hours a business day has been open: the card says so in amber once a day has passed. */
export function hoursOpen(openedAt: string, now: number = Date.now()): number {
  return Math.max(0, Math.floor((now - new Date(openedAt).getTime()) / 3_600_000));
}
