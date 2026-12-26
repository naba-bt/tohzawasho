// lib/plans/invoicing.ts
// What an invoice is for, whether it can still be paid, and what paying it (or taking that back) does to the subscription
// (docs/plans/subscription-plans.md, sections 6 and 7). Pure functions; lib/plans/billing.ts runs them in a transaction.
//
// Two rules hold it together. An invoice is the record of what was sold, so a payment follows the invoice and never what was
// chosen since. And an invoice that no longer describes the subscription cannot be paid: it is replaced by one that does.
import { addDays, dayOfMonth, daysCovered, type Day } from "@/lib/plans/days";
import { PLAN_PRICES, type Period, type Plan } from "@/lib/plans/prices";
import { upgradeForDaysLeft, upgradeToNewPeriod, type UnusedDays } from "@/lib/plans/prorate";
import { daysInPeriodEnding, firstExpiredDay, inTrial, periodEnd, withChangeStarted, type Subscription } from "@/lib/plans/state";

export type InvoiceKind = "trial_end" | "renewal" | "upgrade" | "correction";

/** What a restaurant is on, or will be on. */
export interface PlanChoice {
  plan: Plan;
  period: Period;
}

/** An invoice before it has a number: the columns of subscription_invoices that say what is sold. */
export interface InvoiceTerms extends PlanChoice {
  kind: InvoiceKind;
  covers_from: Day;
  covers_to: Day;
  /** True: carries on from the paid days. False: starts a new period, on the day it is paid or the upgrade is made. */
  continues_period: boolean;
  /** The subscription's paid_until when this was priced. */
  priced_paid_until: Day;
  amount: number;
  credit: number;
  total: number;
}

export interface InvoiceDraft extends InvoiceTerms {
  due_on: Day;
}

/** What a screen shows of an invoice before somebody confirms it. */
export type ShownInvoice = Pick<InvoiceDraft, "plan" | "period" | "covers_from" | "covers_to" | "total">;

export const sameInvoice = (a: ShownInvoice, b: ShownInvoice): boolean =>
  a.plan === b.plan && a.period === b.period && a.covers_from === b.covers_from && a.covers_to === b.covers_to && a.total === b.total;

/** Days to pay an invoice that is not simply due with the end of the paid days. */
const DUE_DAYS = 7;

/** For so many days after the first day without access, a payment still continues the old period (section 5.3). */
const PICK_UP_DAYS = 30;

/** What the next renewal is for: what was chosen, or what a renewal already paid brings, or else the same again. */
export function nextChoice(sub: Subscription): PlanChoice {
  return { plan: sub.pending_plan ?? sub.plan, period: sub.pending_period ?? sub.period };
}

/** Closed for so long that a payment starts a new period on the day it is made. */
export function closedTooLong(sub: Subscription, today: Day): boolean {
  return today > addDays(firstExpiredDay(sub), PICK_UP_DAYS);
}

/** The invoice for the next period, or for the one that opens the restaurant again. */
export function renewalDraft(sub: Subscription, today: Day, { plan, period }: PlanChoice = nextChoice(sub)): InvoiceDraft {
  const continues = !closedTooLong(sub, today);
  const from = continues ? addDays(sub.paid_until, 1) : today;
  const price = PLAN_PRICES[plan][period];
  return {
    kind: continues && inTrial(sub) ? "trial_end" : "renewal",
    plan,
    period,
    covers_from: from,
    covers_to: periodEnd(from, period, continues ? sub.renewal_day : null),
    continues_period: continues,
    priced_paid_until: sub.paid_until,
    amount: price,
    credit: 0,
    total: price,
    due_on: today <= sub.paid_until ? sub.paid_until : addDays(today, DUE_DAYS),
  };
}

interface PaidDays extends PlanChoice, UnusedDays {
  from: Day;
  to: Day;
}

/** The paid days from today on. In two parts when a renewal paid early brings another plan or period. */
function paidDaysLeft(sub: Subscription, today: Day): PaidDays[] {
  const now = withChangeStarted(sub, today);
  const change = now.pending_from;
  const part = (choice: PlanChoice, from: Day, to: Day): PaidDays => ({
    ...choice,
    from,
    to,
    left: daysCovered(from, to),
    inPeriod: daysInPeriodEnding(to, choice.period, now.renewal_day),
  });
  const current = { plan: now.plan, period: now.period };
  const parts = change === null
    ? [part(current, today, now.paid_until)]
    : [part(current, today, addDays(change, -1)), part(nextChoice(now), change, now.paid_until)];
  return parts.filter((p) => p.left > 0);
}

// already_premium: every paid day is a Premium day. no_days_left: nothing is left to upgrade, so a Premium renewal is the way.
// change_waiting: a renewal is already paid and starts later, so a new period cannot start now. credit_covers_price: the unused
// Basic days are worth as much as the new period or more, and a credit is never paid out.
export type UpgradeRefusal = "already_premium" | "no_days_left" | "change_waiting" | "credit_covers_price";

/**
 * Premium for the days already paid at the Basic price: the difference for those days, with the paid period kept as it is; or,
 * with `newPeriod`, a new Premium period from today, less what the unused Basic days had cost (section 6.5).
 */
export function upgradeDraft(
  sub: Subscription,
  today: Day,
  newPeriod: Period | null = null,
): { ok: true; draft: InvoiceDraft } | { ok: false; reason: UpgradeRefusal } {
  if (today > sub.paid_until) return { ok: false, reason: "no_days_left" };
  const onBasic = paidDaysLeft(sub, today).filter((part) => part.plan === "basic");
  if (onBasic.length === 0) return { ok: false, reason: "already_premium" };
  const last = onBasic[onBasic.length - 1];
  const terms = { kind: "upgrade", plan: "premium", priced_paid_until: sub.paid_until, due_on: addDays(today, DUE_DAYS) } as const;

  if (newPeriod !== null) {
    if (withChangeStarted(sub, today).pending_from !== null) return { ok: false, reason: "change_waiting" };
    const charge = upgradeToNewPeriod(newPeriod, last);
    if (!charge.ok) return { ok: false, reason: charge.reason };
    const { amount, credit, total } = charge;
    return { ok: true, draft: { ...terms, period: newPeriod, covers_from: today, covers_to: periodEnd(today, newPeriod), continues_period: false, amount, credit, total } };
  }

  // `left` is at least 1 in every part, so each has a price.
  const amount = onBasic.reduce((sum, part) => {
    const charge = upgradeForDaysLeft(part);
    return sum + (charge.ok ? charge.amount : 0);
  }, 0);
  return { ok: true, draft: { ...terms, period: last.period, covers_from: onBasic[0].from, covers_to: last.to, continues_period: true, amount, credit: 0, total: amount } };
}

/** An issued invoice, as the rules below need it. */
export interface IssuedInvoice extends InvoiceTerms {
  /** The billing day it was issued on. */
  issued_on: Day;
}

// free: it is for nothing. period_changed: the subscription moved on since it was priced. closed_too_long: the paid period has to
// start today. change_waiting: a paid renewal brings another plan or period first, and this one is not for the same.
export type PaymentProblem = "free" | "period_changed" | "closed_too_long" | "change_waiting";

/** Why this invoice cannot be paid as it is, or null when it can (section 6.5: it must still describe the subscription). */
export function paymentProblem(sub: Subscription, invoice: IssuedInvoice, today: Day): PaymentProblem | null {
  if (invoice.total <= 0) return "free";
  if (invoice.kind === "correction") return null;
  if (invoice.priced_paid_until !== sub.paid_until) return "period_changed";

  if (invoice.kind === "upgrade") {
    // Priced for Basic days that were still to come: once the first of them has come, some have been lived at the Basic price.
    const daysToCome = invoice.continues_period && invoice.covers_from > invoice.issued_on;
    return today > sub.paid_until || (daysToCome && today >= invoice.covers_from) ? "period_changed" : null;
  }

  if (invoice.continues_period ? closedTooLong(sub, today) : invoice.covers_from !== today) return "closed_too_long";
  if (invoice.continues_period && invoice.covers_from !== addDays(sub.paid_until, 1)) return "period_changed";
  const now = withChangeStarted(sub, today);
  const next = nextChoice(now);
  return now.pending_from !== null && (invoice.plan !== next.plan || invoice.period !== next.period) ? "change_waiting" : null;
}

/** What to issue in place of an invoice that can no longer be paid: the same sale, for the subscription as it is now. */
export function replacementFor(sub: Subscription, invoice: IssuedInvoice, today: Day): InvoiceDraft | null {
  if (invoice.kind === "correction") return null;
  if (invoice.kind === "upgrade") {
    const upgrade = upgradeDraft(sub, today, invoice.continues_period ? null : invoice.period);
    if (upgrade.ok) return upgrade.draft;
    // Too late for an upgrade: Premium for the next period is what is left to sell.
    return upgrade.reason === "no_days_left" ? renewalDraft(sub, today, { plan: "premium", period: invoice.period }) : null;
  }
  return paymentProblem(sub, invoice, today) === "change_waiting" ? null : renewalDraft(sub, today, { plan: invoice.plan, period: invoice.period });
}

const NO_CHANGE = { pending_plan: null, pending_period: null, pending_from: null } as const;

/** A renewal day is kept only when a shorter month could hide it. */
const renewalDayFrom = (day: number): number | null => (day > 28 ? day : null);

/**
 * The subscription once this invoice is paid; `now` is the moment it is recorded. A renewal never changes the plan or period in
 * force: what it brings starts on its first day. When that day has already come (a payment in the days of grace, or after them)
 * it starts now, and only the bills opened from now on belong to it.
 */
export function afterPayment(sub: Subscription, invoice: InvoiceTerms, today: Day, now: Date): Subscription {
  if (invoice.kind === "correction") return sub;
  const current = withChangeStarted(sub, today);
  const paid = { ...current, cancelled_at: null };

  if (invoice.kind === "upgrade") {
    const premium = { ...paid, plan: "premium" as const, basic_since: null };
    return invoice.continues_period
      // Only the plan was upgraded: a period that was chosen, or already paid for, still comes on its day.
      ? { ...premium, pending_plan: null, pending_from: current.pending_period === null ? null : current.pending_from }
      : { ...premium, ...NO_CHANGE, period: invoice.period, paid_until: invoice.covers_to, renewal_day: renewalDayFrom(dayOfMonth(invoice.covers_from)) };
  }

  const startsOn = dayOfMonth(invoice.covers_from);
  const renewed = {
    ...paid,
    paid_until: invoice.covers_to,
    renewal_day: renewalDayFrom(invoice.continues_period ? (current.renewal_day ?? startsOn) : startsOn),
  };
  if (current.pending_from !== null) return renewed; // paid before the last one has started, and for the same: that one says when
  // Each only where it differs, so a period that stays the same is never held as a change.
  const pending_plan = invoice.plan === current.plan ? null : invoice.plan;
  const pending_period = invoice.period === current.period ? null : invoice.period;
  const pending_from = pending_plan === null && pending_period === null ? null : invoice.covers_from;
  return withChangeStarted({ ...renewed, pending_plan, pending_period, pending_from }, today, now.toISOString());
}

/** The columns a payment stores, for when it is taken back. */
export type BeforePayment = Pick<
  Subscription,
  "paid_until" | "plan" | "period" | "pending_plan" | "pending_period" | "pending_from" | "cancelled_at" | "renewal_day"
>;

/**
 * The subscription once a payment is taken back (section 7.6): as it was before it. Back on Basic, the bills opened while it was
 * Premium can still be settled, counted from now.
 */
export function afterReversal(sub: Subscription, before: BeforePayment, today: Day, now: Date): Subscription {
  const current = withChangeStarted(sub, today);
  const restored = withChangeStarted({ ...sub, ...before }, today);
  const toBasic = restored.plan === "basic" && current.plan === "premium";
  return { ...restored, basic_since: restored.plan === "premium" ? null : toBasic ? now.toISOString() : sub.basic_since };
}

/** The subscription with another last paid day, given or corrected by hand (section 6.11). A trial stays one: its last day moves along. */
export function withPaidUntil(sub: Subscription, paidUntil: Day, renewalDay: number | null = null): Subscription {
  return { ...sub, paid_until: paidUntil, trial_ends_on: inTrial(sub) ? paidUntil : sub.trial_ends_on, renewal_day: renewalDay };
}
