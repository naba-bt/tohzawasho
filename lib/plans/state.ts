// lib/plans/state.ts
// Where a restaurant's subscription stands today (docs/plans/subscription-plans.md, sections 5 and 12.2). Pure functions: the
// state is worked out from the dates each time it is asked for and never stored, so a daily job that did not run gives nobody
// free access and locks nobody out early.
//
// ONE SOURCE. `subscriptions.plan` and `period` are what was paid for last, not always what applies today: a renewal paid
// early for another plan starts later (`pending_from`). So nothing decides anything from those two columns; it asks
// effectivePlan / effectivePeriod. __tests__/plans.test.ts fails when another file reads the table.
import { zonedDayKey } from "@/lib/utils/timezone";
import { addDays, addMonths, type Day } from "@/lib/plans/days";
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
}

export type SubscriptionState = "trial" | "active" | "due_soon" | "grace" | "expired";

/** The plan that applies today, or none once access has ended. */
export type EffectivePlan = Plan | "none";

/** The reminder (invoice, banner and e-mail) starts this many days before the paid days run out, the last one included. */
const REMINDER_DAYS = 7;

const BILLING_DAY_STARTS_AT_MS = 4 * 60 * 60 * 1000;

/**
 * Today, as billing sees it: the date in Bhutan, where the day starts at 04:00 and not at midnight, so a restaurant serving
 * past midnight is never cut off in the middle of service. The database has the same rule in public.billing_today() (066).
 */
export function billingToday(now: Date = new Date()): Day {
  return zonedDayKey(new Date(now.getTime() - BILLING_DAY_STARTS_AT_MS));
}

/** The last day of a period that starts on `from`: a month from 15 January ends on 14 February. */
export function periodEnd(from: Day, period: Period): Day {
  return addDays(addMonths(from, period === "monthly" ? 1 : 12), -1);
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
