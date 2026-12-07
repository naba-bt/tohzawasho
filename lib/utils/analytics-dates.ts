import type { AnalyticsTimeRange } from "@/lib/types/order";
import {
  addZonedDays,
  endOfZonedDay,
  getZonedParts,
  parseZonedDate,
  startOfZonedDay,
  startOfZonedMonth,
  startOfZonedYear,
  zonedDayKey,
  zonedHourKey,
  zonedMonthKey,
} from "@/lib/utils/timezone";

// Date ranges and chart buckets for the dashboard analytics. Everything is
// computed in Bhutan time (see timezone.ts), not in the server's time zone.

export interface RevenuePoint {
  date: string;
  revenue: number;
  orders: number;
}

type RevenueMap = Map<string, { revenue: number; orders: number }>;

const HOUR_MS = 60 * 60 * 1000;
const pad2 = (value: number) => String(value).padStart(2, "0");

/** Start and end instants of the selected period (today, this week, ...). */
export function getDateRange(
  timeRange: AnalyticsTimeRange,
  now: Date = new Date(),
): { startDate: Date; endDate: Date } {
  if (timeRange.start_date && timeRange.end_date) {
    // Custom range: the picked calendar days, both inclusive.
    return {
      startDate: startOfZonedDay(parseZonedDate(timeRange.start_date)),
      endDate: endOfZonedDay(parseZonedDate(timeRange.end_date)),
    };
  }

  const endOfToday = endOfZonedDay(now);

  switch (timeRange.period) {
    case "weekly": {
      // This week, Monday to Sunday.
      const { weekday } = getZonedParts(now);
      const daysSinceMonday = weekday === 0 ? 6 : weekday - 1;
      const startDate = startOfZonedDay(addZonedDays(now, -daysSinceMonday));
      return {
        startDate,
        endDate: endOfZonedDay(addZonedDays(startDate, 6)),
      };
    }
    case "monthly":
      return { startDate: startOfZonedMonth(now), endDate: endOfToday };
    case "yearly":
      return { startDate: startOfZonedYear(now), endDate: endOfToday };
    case "daily":
    default:
      // Today only (also the default).
      return { startDate: startOfZonedDay(now), endDate: endOfToday };
  }
}

/** The chart bucket a payment falls into for the given period. */
export function revenueBucketKey(
  paidAt: Date,
  period: AnalyticsTimeRange["period"],
): string {
  if (period === "yearly") return zonedMonthKey(paidAt); // YYYY-MM
  if (period === "daily") return zonedHourKey(paidAt); // YYYY-MM-DDTHH:00:00
  return zonedDayKey(paidAt); // YYYY-MM-DD (weekly, monthly, custom)
}

const emptyBucket = { revenue: 0, orders: 0 };

/**
 * One point per hour from midnight until now (no future hours). With `fromStart` it begins at the hour of `startDate`
 * instead (the business day's chart: the day may have opened yesterday evening). Bhutan is a whole number of hours from UTC,
 * so flooring the instant to the hour is flooring the local hour.
 */
export function fillHourlyRevenue(
  revenueMap: RevenueMap,
  startDate: Date,
  endDate: Date,
  now: Date = new Date(),
  fromStart = false,
): RevenuePoint[] {
  const result: RevenuePoint[] = [];
  let current = fromStart ? new Date(Math.floor(startDate.getTime() / HOUR_MS) * HOUR_MS) : startOfZonedDay(startDate);
  const last = Math.min(endDate.getTime(), now.getTime());

  while (current.getTime() <= last) {
    const key = zonedHourKey(current);
    const data = revenueMap.get(key) ?? emptyBucket;
    result.push({ date: key, revenue: data.revenue, orders: data.orders });
    current = new Date(current.getTime() + HOUR_MS);
  }

  return result;
}

/** One point per calendar day from start to end, inclusive. */
export function fillDailyRevenue(
  revenueMap: RevenueMap,
  startDate: Date,
  endDate: Date,
): RevenuePoint[] {
  const result: RevenuePoint[] = [];
  let current = startOfZonedDay(startDate);
  const last = endOfZonedDay(endDate).getTime();

  while (current.getTime() <= last) {
    const key = zonedDayKey(current);
    const data = revenueMap.get(key) ?? emptyBucket;
    result.push({ date: key, revenue: data.revenue, orders: data.orders });
    current = addZonedDays(current, 1);
  }

  return result;
}

/** One point per month from the start month to the end month, inclusive. */
export function fillMonthlyRevenue(
  revenueMap: RevenueMap,
  startDate: Date,
  endDate: Date,
): RevenuePoint[] {
  const result: RevenuePoint[] = [];
  const start = getZonedParts(startDate);
  const end = getZonedParts(endDate);

  let year = start.year;
  let month = start.month; // 1-12

  while (year < end.year || (year === end.year && month <= end.month)) {
    const key = `${year}-${pad2(month)}`;
    const data = revenueMap.get(key) ?? emptyBucket;
    result.push({
      date: `${key}-01`,
      revenue: data.revenue,
      orders: data.orders,
    });

    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }

  return result;
}
