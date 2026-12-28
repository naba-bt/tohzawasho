// lib/plans/state.ts
// Where a restaurant's subscription stands today (docs/plans/subscription-plans.md, sections 5 and 12.2). Pure functions: the
// state is worked out from the dates each time it is asked for and never stored, so a daily job that did not run gives nobody
// free access and locks nobody out early.
//
// ONE SOURCE. `subscriptions.plan` and `period` are what was paid for last, not always what applies today: a renewal paid
// early for another plan starts later (`pending_from`). So nothing decides anything from those two columns; it asks
// effectivePlan / effectivePeriod. __tests__/plans.test.ts fails when another file reads the table.
import { zonedDayKey, zonedTimeToUtc } from "@/lib/utils/timezone";
import { addDays, addMonths, daysCovered, type Day } from "@/lib/plans/days";
import type { Period, Plan } from "@/lib/plans/prices";

/** A row of `subscriptions` as these functions need it. Dates are "YYYY-MM-DD" (see lib/plans/days.ts). */
export interface Subscription {
  plan: Plan;
  period: Period;
  /** The last billing day paid for, or the last day of the trial. */
  paid_until: Day;
  trial_ends_on: Day | null;
  grace_days: number;
  /** What the owner chose for the next renewal; each counts on its own. */
  pending_plan: Plan | null;
  pending_period: Period | null;
  /** The first day of the paid renewal that carries the choice. Null until that renewal is paid. */
  pending_from: Day | null;
  cancelled_at: string | null;
  /** The moment of the switch to Basic, once a payment, a reversed one or the daily job has written it down. */
  basic_since: string | null;
  /**
   * The day of the month new periods start on, kept only for the 29th to the 31st: a shorter month starts one earlier, and
   * without this the restaurant would stay on that earlier day for good. Null: the day after `paid_until` says it.
   */
  renewal_day: number | null;
}

export type SubscriptionState = "trial" | "active" | "due_soon" | "grace" | "expired";

/** The plan that applies today, or none once access has ended. */
export type EffectivePlan = Plan | "none";

/** What a restaurant may use right now. */
export interface PlanAccess {
  plan: EffectivePlan;
  /**
   * Set only in the first days after a switch to Basic: the moment of the switch. Bills opened before it can still be settled
   * (section 6.6). An ISO time.
   */
  settleBefore: string | null;
}

export const FULL_ACCESS: PlanAccess = { plan: "premium", settleBefore: null };
export const NO_ACCESS: PlanAccess = { plan: "none", settleBefore: null };

/** The reminder (invoice, banner and e-mail) starts this many days before the paid days run out, the last one included. */
const REMINDER_DAYS = 7;

/** How long after a switch to Basic the bills that were open can still be settled. */
const SETTLE_DAYS = 7;

const HOUR_MS = 60 * 60 * 1000;
const BILLING_DAY_STARTS_AT = 4; // o'clock in Bhutan

/**
 * Today, as billing sees it: the date in Bhutan, where the day starts at 04:00 and not at midnight, so a restaurant serving
 * past midnight is never cut off in the middle of service. The database has the same rule in public.billing_today() (066).
 */
export function billingToday(now: Date = new Date()): Day {
  return zonedDayKey(new Date(now.getTime() - BILLING_DAY_STARTS_AT * HOUR_MS));
}

/** The moment a billing day starts: 04:00 in Bhutan. */
export function billingDayStart(day: Day): Date {
  const [year, month, date] = day.split("-").map(Number);
  return zonedTimeToUtc({ year, month, day: date, hour: BILLING_DAY_STARTS_AT });
}

const monthsIn = (period: Period): number => (period === "monthly" ? 1 : 12);

/** The last day of a period that starts on `from`: a month from 15 January ends on 14 February. */
export function periodEnd(from: Day, period: Period, renewalDay?: number | null): Day {
  return addDays(addMonths(from, monthsIn(period), renewalDay ?? undefined), -1);
}

/** How many days the period that ends on `lastDay` has. */
export function daysInPeriodEnding(lastDay: Day, period: Period, renewalDay?: number | null): number {
  return daysCovered(addMonths(addDays(lastDay, 1), -monthsIn(period), renewalDay ?? undefined), lastDay);
}

/**
 * No real end date yet: every restaurant starts so until it is given one (migration 066), or a trial once those begin. Nothing is
 * invoiced for it.
 */
export function isOpenEnded(sub: Pick<Subscription, "paid_until">): boolean {
  return sub.paid_until >= "2099-12-31";
}

/** Still in the free trial: nothing has been paid yet (a first payment moves `paid_until` past the trial's last day). */
export function inTrial(sub: Pick<Subscription, "paid_until" | "trial_ends_on">): boolean {
  return sub.trial_ends_on !== null && sub.paid_until <= sub.trial_ends_on;
}

/** The day the reminder starts and the renewal invoice is issued. */
export function dueSoonFrom(sub: Pick<Subscription, "paid_until">): Day {
  return addDays(sub.paid_until, 1 - REMINDER_DAYS);
}

/** The last day the restaurant can use the app without paying. A cancelled subscription has no days of grace. */
export function lastDayOfAccess(sub: Pick<Subscription, "paid_until" | "grace_days" | "cancelled_at">): Day {
  return sub.cancelled_at === null ? addDays(sub.paid_until, sub.grace_days) : sub.paid_until;
}

/** The first day without access. The 30 days in which a late payment still continues the old period are counted from it. */
export function firstExpiredDay(sub: Pick<Subscription, "paid_until" | "grace_days" | "cancelled_at">): Day {
  return addDays(lastDayOfAccess(sub), 1);
}

/** Every day is in exactly one state. "trial" and "active" are the same days; the first is only while nothing has been paid. */
export function subscriptionState(sub: Subscription, today: Day): SubscriptionState {
  if (today < dueSoonFrom(sub)) return inTrial(sub) ? "trial" : "active";
  if (today <= sub.paid_until) return "due_soon";
  return today <= lastDayOfAccess(sub) ? "grace" : "expired";
}

const changeHasStarted = (sub: Subscription, today: Day) => sub.pending_from !== null && today >= sub.pending_from;

/** The plan that applies today. */
export function effectivePlan(sub: Subscription, today: Day): EffectivePlan {
  if (subscriptionState(sub, today) === "expired") return "none";
  return (changeHasStarted(sub, today) ? sub.pending_plan : null) ?? sub.plan;
}

/** The period that applies today: monthly or yearly. Kept when access has ended, for the invoice that opens it again. */
export function effectivePeriod(sub: Subscription, today: Day): Period {
  return (changeHasStarted(sub, today) ? sub.pending_period : null) ?? sub.period;
}

/**
 * The subscription with a change whose first day has come written into `plan` and `period`. It says nothing effectivePlan did not
 * already say; the daily job and every billing change store it, so that the next change starts from what applies.
 *
 * `since` is the moment of a switch to Basic, from which the bills that were open can still be settled for some days: the start
 * of that first day, or the moment a payment was recorded when that came later (a renewal paid in the days of grace, when the
 * restaurant was still on Premium and taking orders).
 */
export function withChangeStarted(sub: Subscription, today: Day, since?: string): Subscription {
  if (sub.pending_from === null || !changeHasStarted(sub, today)) return sub;
  const plan = sub.pending_plan ?? sub.plan;
  const toBasic = plan === "basic" && sub.plan === "premium";
  return {
    ...sub,
    plan,
    period: sub.pending_period ?? sub.period,
    pending_plan: null,
    pending_period: null,
    pending_from: null,
    basic_since: plan === "premium" ? null : toBasic ? (since ?? billingDayStart(sub.pending_from).toISOString()) : sub.basic_since,
  };
}

/** The moment from which the bills that were open at a switch to Basic can no longer be settled. */
export const settleEnds = (since: string): Date => new Date(Date.parse(since) + SETTLE_DAYS * 24 * HOUR_MS);

/** What the subscription gives right now: the plan, and whether bills from before a switch to Basic can still be settled. */
export function planAccess(sub: Subscription, now: Date = new Date()): PlanAccess {
  const today = billingToday(now);
  const plan = effectivePlan(sub, today);
  const since = plan === "basic" ? withChangeStarted(sub, today).basic_since : null;
  const settling = since !== null && now < settleEnds(since);
  return { plan, settleBefore: settling ? since : null };
}
