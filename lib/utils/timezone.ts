// Time zone helpers for "today", weekly/monthly ranges and hourly buckets.
//
// The server (Vercel) runs in UTC, so Date#setHours/getHours would give UTC days
// and hours. Restaurants run on Bhutan time, so analytics must use it explicitly.
// Asia/Thimphu is UTC+6 all year (no daylight saving), but the helpers work from
// the IANA zone so they stay correct if that ever changes.

export const APP_TIME_ZONE = "Asia/Thimphu";

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday ... 6 = Saturday
}

const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const formatters = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      weekday: "short",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The wall-clock date and time of an instant in the given time zone. */
export function getZonedParts(
  date: Date,
  timeZone: string = APP_TIME_ZONE,
): ZonedParts {
  const values: Record<string, string> = {};
  for (const part of getFormatter(timeZone).formatToParts(date)) {
    values[part.type] = part.value;
  }
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
    weekday: WEEKDAYS[values.weekday] ?? 0,
  };
}

// Zone offset (zoned wall clock minus UTC) in ms at the given instant.
function getOffsetMs(date: Date, timeZone: string): number {
  const p = getZonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

export interface ZonedDateTime {
  year: number;
  month: number; // 1-12; out-of-range values roll over like Date.UTC
  day: number;
  hour?: number;
  minute?: number;
  second?: number;
  millisecond?: number;
}

/** The instant at which the zone's wall clock shows the given date and time. */
export function zonedTimeToUtc(
  value: ZonedDateTime,
  timeZone: string = APP_TIME_ZONE,
): Date {
  const guess = Date.UTC(
    value.year,
    value.month - 1,
    value.day,
    value.hour ?? 0,
    value.minute ?? 0,
    value.second ?? 0,
    value.millisecond ?? 0,
  );
  const firstOffset = getOffsetMs(new Date(guess), timeZone);
  let result = guess - firstOffset;
  const secondOffset = getOffsetMs(new Date(result), timeZone);
  if (secondOffset !== firstOffset) result = guess - secondOffset;
  return new Date(result);
}

/** 00:00:00.000 of the zone's calendar day containing the instant. */
export function startOfZonedDay(
  date: Date,
  timeZone: string = APP_TIME_ZONE,
): Date {
  const p = getZonedParts(date, timeZone);
  return zonedTimeToUtc({ year: p.year, month: p.month, day: p.day }, timeZone);
}

/** 23:59:59.999 of the zone's calendar day containing the instant. */
export function endOfZonedDay(
  date: Date,
  timeZone: string = APP_TIME_ZONE,
): Date {
  const p = getZonedParts(date, timeZone);
  return zonedTimeToUtc(
    {
      year: p.year,
      month: p.month,
      day: p.day,
      hour: 23,
      minute: 59,
      second: 59,
      millisecond: 999,
    },
    timeZone,
  );
}

/** Same wall-clock time, `days` calendar days later (or earlier if negative). */
export function addZonedDays(
  date: Date,
  days: number,
  timeZone: string = APP_TIME_ZONE,
): Date {
  const p = getZonedParts(date, timeZone);
  return zonedTimeToUtc(
    {
      year: p.year,
      month: p.month,
      day: p.day + days,
      hour: p.hour,
      minute: p.minute,
      second: p.second,
    },
    timeZone,
  );
}

/** Midnight of the first day of the zone's month containing the instant. */
export function startOfZonedMonth(
  date: Date,
  timeZone: string = APP_TIME_ZONE,
): Date {
  const p = getZonedParts(date, timeZone);
  return zonedTimeToUtc({ year: p.year, month: p.month, day: 1 }, timeZone);
}

/** Midnight of 1 January of the zone's year containing the instant. */
export function startOfZonedYear(
  date: Date,
  timeZone: string = APP_TIME_ZONE,
): Date {
  const p = getZonedParts(date, timeZone);
  return zonedTimeToUtc({ year: p.year, month: 1, day: 1 }, timeZone);
}

const pad2 = (value: number) => String(value).padStart(2, "0");

/** "YYYY-MM-DD" in the zone. */
export function zonedDayKey(
  date: Date,
  timeZone: string = APP_TIME_ZONE,
): string {
  const p = getZonedParts(date, timeZone);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** "YYYY-MM-DDTHH:00:00" in the zone (a naive local-time key, no offset). */
export function zonedHourKey(
  date: Date,
  timeZone: string = APP_TIME_ZONE,
): string {
  const p = getZonedParts(date, timeZone);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:00:00`;
}

/** "YYYY-MM" in the zone. */
export function zonedMonthKey(
  date: Date,
  timeZone: string = APP_TIME_ZONE,
): string {
  const p = getZonedParts(date, timeZone);
  return `${p.year}-${pad2(p.month)}`;
}

/** Hour of day (0-23) in the zone. */
export function zonedHour(
  date: Date,
  timeZone: string = APP_TIME_ZONE,
): number {
  return getZonedParts(date, timeZone).hour;
}

/**
 * Turns a date-picker value into an instant in the zone. A plain "YYYY-MM-DD"
 * means that calendar day in the zone (new Date("YYYY-MM-DD") would mean UTC
 * midnight). Anything else is read as an instant and mapped to its zone date.
 */
export function parseZonedDate(
  input: string,
  timeZone: string = APP_TIME_ZONE,
): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.trim());
  if (match) {
    return zonedTimeToUtc(
      { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) },
      timeZone,
    );
  }
  return new Date(input);
}
