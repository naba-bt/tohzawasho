// lib/plans/days.ts
// Calendar days for billing, as "YYYY-MM-DD" strings. No clock, no time zone and no Date in or out, so a day can never shift
// by one between the server (UTC), Bhutan and the database. Plain strings also compare in date order (`a <= b`).
//
// Read a `date` column as text (to_char(col, 'YYYY-MM-DD')): node-postgres turns a bare one into a Date at the server's midnight.

/** A calendar day, "YYYY-MM-DD". */
export type Day = string;

const DAY_MS = 24 * 60 * 60 * 1000;

function toUtc(day: Day): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const time = match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : NaN;
  // Date.UTC rolls 30 February over into March: a day that does not come back the same is not a real day.
  if (Number.isNaN(time) || fromUtc(time) !== day) throw new RangeError(`Not a calendar day: ${day}`);
  return time;
}

function fromUtc(time: number): Day {
  return new Date(time).toISOString().slice(0, 10);
}

/** `days` later, or earlier when negative. */
export function addDays(day: Day, days: number): Day {
  return fromUtc(toUtc(day) + days * DAY_MS);
}

/** The day of the month, 1 to 31. */
export function dayOfMonth(day: Day): number {
  return new Date(toUtc(day)).getUTCDate();
}

/**
 * `months` later on the same day of the month, or on the month's last day when it is shorter (as Postgres does it). `onDay`
 * asks for another day of the month: from 28 February, one month later on the 31st is 31 March.
 */
export function addMonths(day: Day, months: number, onDay: number = dayOfMonth(day)): Day {
  const from = new Date(toUtc(day));
  const year = from.getUTCFullYear();
  const month = from.getUTCMonth() + months;
  const lastOfMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return fromUtc(Date.UTC(year, month, Math.min(onDay, lastOfMonth)));
}

/** How many days `from` to `to` covers, counting both. 0 or less when `to` is before `from`. */
export function daysCovered(from: Day, to: Day): number {
  return (toUtc(to) - toUtc(from)) / DAY_MS + 1;
}
