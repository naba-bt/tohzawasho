import { describe, expect, it } from "vitest";
import { addDays, addMonths, daysCovered, type Day } from "@/lib/plans/days";
import {
  afterPayment,
  afterReversal,
  closedTooLong,
  nextChoice,
  paymentProblem,
  renewalDraft,
  replacementFor,
  upgradeDraft,
  withPaidUntil,
  type InvoiceDraft,
  type IssuedInvoice,
  type PlanChoice,
} from "@/lib/plans/invoicing";
import type { Period } from "@/lib/plans/prices";
import { billingDayStart, effectivePeriod, effectivePlan, planAccess, subscriptionState, type Subscription } from "@/lib/plans/state";

// What is invoiced and what a payment does, without a database (docs/plans/subscription-plans.md, sections 5.3, 6.3 to 6.9 and
// 15). The same steps through the real tables are in subscription-billing-db.test.ts.

const sub = (over: Partial<Subscription> = {}): Subscription => ({
  plan: "premium", period: "monthly", paid_until: "2027-03-14", trial_ends_on: null, grace_days: 7, pending_plan: null,
  pending_period: null, pending_from: null, cancelled_at: null, basic_since: null, renewal_day: null, ...over,
});
/** Noon in Bhutan. */
const at = (day: Day) => new Date(`${day}T06:00:00Z`);
const issued = (draft: InvoiceDraft, on: Day): IssuedInvoice => ({ ...draft, issued_on: on });
const renewal = (s: Subscription, on: Day, choice?: PlanChoice) => issued(renewalDraft(s, on, choice), on);
const upgrade = (s: Subscription, on: Day, newPeriod: Period | null = null): IssuedInvoice => {
  const offer = upgradeDraft(s, on, newPeriod);
  if (!offer.ok) throw new Error(`no upgrade: ${offer.reason}`);
  return issued(offer.draft, on);
};
/** Pays it, after checking that it may be paid. */
const pay = (s: Subscription, invoice: IssuedInvoice, on: Day) => {
  expect(paymentProblem(s, invoice, on)).toBeNull();
  return afterPayment(s, invoice, on, at(on));
};
const plansOn = (s: Subscription, days: Day[]) => days.map((day) => effectivePlan(s, day));

const BASIC: PlanChoice = { plan: "basic", period: "monthly" };

describe("the renewal invoice", () => {
  it("carries on from the paid days, at the price of what was chosen", () => {
    expect(renewalDraft(sub(), "2027-03-08")).toEqual({
      kind: "renewal", plan: "premium", period: "monthly", covers_from: "2027-03-15", covers_to: "2027-04-14", continues_period: true,
      priced_paid_until: "2027-03-14", amount: 1480, credit: 0, total: 1480, due_on: "2027-03-14",
    });
    expect(renewalDraft(sub({ pending_plan: "basic", pending_period: "yearly" }), "2027-03-08")).toMatchObject({
      plan: "basic", period: "yearly", covers_from: "2027-03-15", covers_to: "2028-03-14", total: 4890,
    });
  });

  it("gives a week to pay once the paid days are over", () => {
    expect(renewalDraft(sub(), "2027-03-14").due_on).toBe("2027-03-14");
    expect(renewalDraft(sub(), "2027-03-15").due_on).toBe("2027-03-22");
  });

  it("is the first period's invoice while the trial has not been paid", () => {
    const trial = sub({ trial_ends_on: "2027-03-14" });
    expect(renewalDraft(trial, "2027-03-08").kind).toBe("trial_end");
    expect(renewalDraft(pay(trial, renewal(trial, "2027-03-08"), "2027-03-10"), "2027-04-08").kind).toBe("renewal");
  });

  it("continues the old period up to 30 days after the first day without access, and starts today after that", () => {
    const late = "2027-04-21"; // access ended after 21 March, so 22 March + 30
    expect(closedTooLong(sub(), late)).toBe(false);
    expect(renewalDraft(sub(), late)).toMatchObject({ covers_from: "2027-03-15", continues_period: true });
    expect(renewalDraft(sub(), addDays(late, 1))).toMatchObject({ covers_from: "2027-04-22", covers_to: "2027-05-21", continues_period: false });
    // Cancelled: no days of grace, so counted from 15 March.
    const cancelled = sub({ cancelled_at: "2027-03-01T00:00:00Z" });
    expect(closedTooLong(cancelled, "2027-04-14")).toBe(false);
    expect(closedTooLong(cancelled, "2027-04-15")).toBe(true);
  });
});

describe("renewing on the 29th to the 31st", () => {
  it("keeps the day through short months, in both plans and periods", () => {
    let s = sub({ paid_until: "2027-01-30" });
    const starts: Day[] = [];
    for (let i = 0; i < 14; i++) {
      const invoice = renewal(s, s.paid_until);
      starts.push(invoice.covers_from);
      s = pay(s, invoice, s.paid_until);
    }
    expect(starts).toEqual(Array.from({ length: 14 }, (_, i) => addMonths("2027-01-31", i)));
  });

  it("does not remember a day that every month has", () => {
    expect(pay(sub(), renewal(sub(), "2027-03-10"), "2027-03-10").renewal_day).toBeNull();
    // An end date set by hand, or a new period, starts from its own day.
    expect(withPaidUntil(sub({ renewal_day: 31 }), "2027-04-20").renewal_day).toBeNull();
    const long = sub({ plan: "basic", renewal_day: 31, paid_until: "2027-02-27" });
    expect(pay(long, upgrade(long, "2027-02-10", "monthly"), "2027-02-10")).toMatchObject({ renewal_day: null, paid_until: "2027-03-09" });
  });
});

describe("paying a renewal", () => {
  it("adds the period and changes nothing else when it is for the same", () => {
    expect(pay(sub(), renewal(sub(), "2027-03-08"), "2027-03-09")).toEqual(sub({ paid_until: "2027-04-14" }));
  });

  it("paid early for Basic: Premium to the last paid day, Basic from the next", () => {
    const s = pay(sub(), renewal(sub(), "2027-03-08", BASIC), "2027-03-09");
    expect(s).toMatchObject({ plan: "premium", pending_plan: "basic", pending_period: null, pending_from: "2027-03-15", paid_until: "2027-04-14" });
    expect(plansOn(s, ["2027-03-09", "2027-03-14", "2027-03-15", "2027-04-21", "2027-04-22"])).toEqual(["premium", "premium", "basic", "basic", "none"]);
    expect(planAccess(s, at("2027-03-15")).settleBefore).toBe(billingDayStart("2027-03-15").toISOString());
  });

  it("paid in the days of grace for Basic: Basic at once, and the bills opened until then can be settled", () => {
    const paidAt = at("2027-03-18");
    const s = pay(sub(), renewal(sub(), "2027-03-08", BASIC), "2027-03-18");
    expect(s).toMatchObject({ plan: "basic", pending_plan: null, pending_from: null, paid_until: "2027-04-14", basic_since: paidAt.toISOString() });
    // Not from 15 March, when the restaurant was still taking orders on Premium.
    expect(planAccess(s, paidAt).settleBefore).toBe(paidAt.toISOString());
  });

  it("for another period: from the first day of the new one", () => {
    const s = pay(sub(), renewal(sub(), "2027-03-08", { plan: "premium", period: "yearly" }), "2027-03-09");
    expect(s).toMatchObject({ pending_plan: null, pending_period: "yearly", pending_from: "2027-03-15", paid_until: "2028-03-14" });
    expect(["2027-03-14", "2027-03-15"].map((day) => effectivePeriod(s, day))).toEqual(["monthly", "yearly"]);
  });

  it("follows the invoice, not what was chosen after it was issued", () => {
    const s = sub({ pending_plan: "basic" });
    const paid = pay(s, renewal(s, "2027-03-08", { plan: "premium", period: "monthly" }), "2027-03-09");
    expect(paid).toMatchObject({ plan: "premium", pending_plan: null, pending_from: null });
  });

  it("is not thrown back by an earlier change that nobody has written down yet", () => {
    const s = sub({ pending_plan: "basic", pending_period: "yearly", pending_from: "2027-03-15", paid_until: "2028-03-14" });
    for (const plan of ["basic", "premium"] as const) {
      const paid = pay(s, renewal(s, "2028-03-08", { plan, period: "yearly" }), "2028-03-09");
      expect(paid).toMatchObject({ plan: "basic", period: "yearly", paid_until: "2029-03-14" });
      expect(plansOn(paid, ["2028-03-14", "2028-03-15"])).toEqual(["basic", plan]);
      expect(effectivePeriod(paid, "2028-03-14")).toBe("yearly");
    }
  });

  it("undoes a cancellation", () => {
    const s = sub({ cancelled_at: "2027-03-01T00:00:00Z" });
    expect(pay(s, renewal(s, "2027-03-08"), "2027-03-09").cancelled_at).toBeNull();
  });

  it("opens a restaurant that was closed for long, from today", () => {
    const today = "2027-06-10";
    const s = pay(sub(), renewal(sub(), today, BASIC), today);
    expect(s).toMatchObject({ plan: "basic", paid_until: "2027-07-09", basic_since: at(today).toISOString() });
    expect(subscriptionState(s, today)).toBe("active");
  });
});

describe("an invoice that no longer describes the subscription", () => {
  it("is refused once the paid days have moved, and replaced for the new ones", () => {
    const old = renewal(sub(), "2027-03-08");
    const moved = withPaidUntil(sub(), "2027-03-24");
    expect(paymentProblem(moved, old, "2027-03-10")).toBe("period_changed");
    expect(replacementFor(moved, old, "2027-03-10")).toMatchObject({ covers_from: "2027-03-25", covers_to: "2027-04-24" });
  });

  it("is refused after 30 days without access, and replaced by one from today", () => {
    const old = renewal(sub(), "2027-03-08");
    expect(paymentProblem(sub(), old, "2027-04-21")).toBeNull();
    expect(paymentProblem(sub(), old, "2027-04-22")).toBe("closed_too_long");
    const again = issued(replacementFor(sub(), old, "2027-04-22")!, "2027-04-22");
    expect(again).toMatchObject({ covers_from: "2027-04-22", continues_period: false, total: 1480 });
    expect(pay(sub(), again, "2027-04-22").paid_until).toBe("2027-05-21");
    // Not paid that day after all: the period would no longer start on the day it is paid.
    expect(paymentProblem(sub(), again, "2027-04-23")).toBe("closed_too_long");
  });

  it("is refused for another plan while a renewal that is already paid brings its own", () => {
    const s = pay(sub(), renewal(sub(), "2027-03-08", BASIC), "2027-03-09");
    expect(paymentProblem(s, renewal(s, "2027-03-10", { plan: "premium", period: "monthly" }), "2027-03-10")).toBe("change_waiting");
    expect(replacementFor(s, renewal(s, "2027-03-10", { plan: "premium", period: "monthly" }), "2027-03-10")).toBeNull();
    // The next one, for the same plan, may be paid ahead: the change keeps its day.
    expect(pay(s, renewal(s, "2027-03-10"), "2027-03-10")).toMatchObject({ pending_plan: "basic", pending_from: "2027-03-15", paid_until: "2027-05-14" });
  });

  it("for nothing is never paid; a correction is, and changes nothing", () => {
    expect(paymentProblem(sub(), { ...renewal(sub(), "2027-03-08"), total: 0 }, "2027-03-08")).toBe("free");
    const correction: IssuedInvoice = { ...renewal(sub(), "2027-03-08"), kind: "correction", priced_paid_until: "2027-01-01", total: 200, amount: 200 };
    expect(pay(sub(), correction, "2027-05-30")).toEqual(sub());
    expect(replacementFor(sub(), correction, "2027-05-30")).toBeNull();
  });
});

describe("upgrading to Premium (every row of the table in section 6.5)", () => {
  const onBasic = sub({ plan: "basic" });

  it("active, same period: the difference for the days left, and the end stays", () => {
    const invoice = upgrade(onBasic, "2027-03-03");
    // 12 of the 28 days from 15 February, at 1,480 - 480 a month.
    expect(invoice).toMatchObject({ kind: "upgrade", covers_from: "2027-03-03", covers_to: "2027-03-14", continues_period: true, amount: Math.round((1000 * 12) / 28), credit: 0 });
    expect(pay(onBasic, invoice, "2027-03-05")).toEqual(sub());
  });

  it("active, monthly to yearly: a new year from today, less the unused days", () => {
    const invoice = upgrade(onBasic, "2027-03-03", "yearly");
    expect(invoice).toMatchObject({ period: "yearly", covers_from: "2027-03-03", covers_to: "2028-03-02", continues_period: false, amount: 14960, credit: Math.round((480 * 12) / 28) });
    expect(invoice.total).toBe(invoice.amount - invoice.credit);
    expect(pay(onBasic, invoice, "2027-03-03")).toEqual(sub({ period: "yearly", paid_until: "2028-03-02" }));
  });

  it("yearly Basic to monthly Premium: only for the rest of the paid year", () => {
    const yearly = sub({ plan: "basic", period: "yearly", paid_until: "2027-12-31" });
    expect(upgradeDraft(yearly, "2027-03-03", "monthly")).toEqual({ ok: false, reason: "credit_covers_price" });
    expect(pay(yearly, upgrade(yearly, "2027-03-03"), "2027-03-03")).toMatchObject({ plan: "premium", period: "yearly", paid_until: "2027-12-31" });
  });

  it("on the last paid day: one day", () => {
    expect(upgrade(onBasic, "2027-03-14").total).toBe(Math.round(1000 / 28));
  });

  it("in grace or after it: no upgrade, a Premium renewal instead, at once", () => {
    for (const today of ["2027-03-15", "2027-03-21", "2027-03-22", "2027-04-10"]) {
      expect(upgradeDraft(onBasic, today)).toEqual({ ok: false, reason: "no_days_left" });
      expect(pay(onBasic, renewal(onBasic, today, { plan: "premium", period: "monthly" }), today)).toEqual(sub({ paid_until: "2027-04-14" }));
    }
  });

  it("already Premium for all the paid days: nothing to sell", () => {
    expect(upgradeDraft(sub(), "2027-03-03")).toEqual({ ok: false, reason: "already_premium" });
    expect(upgradeDraft(sub({ pending_plan: "basic" }), "2027-03-03")).toEqual({ ok: false, reason: "already_premium" });
  });

  it("the renewal already paid too: the difference for all the days, in both periods", () => {
    const ahead = pay(onBasic, renewal(onBasic, "2027-03-08"), "2027-03-09"); // Basic to 14 April
    const invoice = upgrade(ahead, "2027-03-09");
    expect(invoice).toMatchObject({ covers_from: "2027-03-09", covers_to: "2027-04-14", total: Math.round((1000 * daysCovered("2027-03-09", "2027-04-14")) / 31) });
    expect(pay(ahead, invoice, "2027-03-09")).toEqual(sub({ paid_until: "2027-04-14" }));
  });

  it("a Basic renewal paid early: only the days that would be Basic, and Premium goes on", () => {
    const locked = pay(sub(), renewal(sub(), "2027-03-08", BASIC), "2027-03-09");
    const invoice = upgrade(locked, "2027-03-10");
    expect(invoice).toMatchObject({ covers_from: "2027-03-15", covers_to: "2027-04-14", total: 1000 });
    expect(upgradeDraft(locked, "2027-03-10", "yearly")).toEqual({ ok: false, reason: "change_waiting" });
    const s = pay(locked, invoice, "2027-03-14");
    expect(s).toEqual(sub({ paid_until: "2027-04-14" }));
    expect(plansOn(s, ["2027-03-14", "2027-03-15", "2027-03-16"])).toEqual(["premium", "premium", "premium"]);
  });

  it("a Basic YEARLY renewal paid early: the year stays, and still starts on its day", () => {
    const locked = pay(sub(), renewal(sub(), "2027-03-08", { plan: "basic", period: "yearly" }), "2027-03-09");
    const invoice = upgrade(locked, "2027-03-10");
    expect(invoice).toMatchObject({ period: "yearly", covers_from: "2027-03-15", covers_to: "2028-03-14", total: 14960 - 4890 });
    const s = pay(locked, invoice, "2027-03-10");
    expect(s).toMatchObject({ plan: "premium", period: "monthly", pending_plan: null, pending_period: "yearly", pending_from: "2027-03-15" });
    expect(["2027-03-14", "2027-03-15"].map((day) => [effectivePlan(s, day), effectivePeriod(s, day)])).toEqual([["premium", "monthly"], ["premium", "yearly"]]);
  });

  it("that difference can be paid until the first Basic day starts at 04:00, and is priced again after", () => {
    const locked = pay(sub(), renewal(sub(), "2027-03-08", BASIC), "2027-03-09");
    const invoice = upgrade(locked, "2027-03-10");
    expect(paymentProblem(locked, invoice, "2027-03-14")).toBeNull();
    expect(paymentProblem(locked, invoice, "2027-03-15")).toBe("period_changed");
    expect(replacementFor(locked, invoice, "2027-03-17")).toMatchObject({ covers_from: "2027-03-17", total: Math.round((1000 * 29) / 31) });
  });

  it("keeps a period that was chosen for the next renewal", () => {
    const s = pay(sub({ plan: "basic", pending_period: "yearly" }), upgrade(sub({ plan: "basic", pending_period: "yearly" }), "2027-03-03"), "2027-03-03");
    expect(nextChoice(s)).toEqual({ plan: "premium", period: "yearly" });
  });
});

describe("the order the two are paid in (section 6.5)", () => {
  const onBasic = sub({ plan: "basic" });

  it("A, the upgrade first: the renewal is the Premium one", () => {
    const upgraded = pay(onBasic, upgrade(onBasic, "2027-03-03"), "2027-03-10");
    const s = pay(upgraded, renewal(upgraded, "2027-03-10"), "2027-03-12");
    expect(s).toEqual(sub({ paid_until: "2027-04-14" }));
  });

  it("B, the renewal first: the old upgrade is refused, and the new one covers both periods", () => {
    const old = upgrade(onBasic, "2027-03-03");
    const renewed = pay(onBasic, renewal(onBasic, "2027-03-08"), "2027-03-09");
    expect(paymentProblem(renewed, old, "2027-03-10")).toBe("period_changed");
    const again = issued(replacementFor(renewed, old, "2027-03-10")!, "2027-03-10");
    expect(again).toMatchObject({ kind: "upgrade", covers_to: "2027-04-14" });
    expect(pay(renewed, again, "2027-03-10")).toEqual(sub({ paid_until: "2027-04-14" }));
  });

  it("C, the upgrade after the paid days: refused, and Premium for the next period takes its place", () => {
    const old = upgrade(onBasic, "2027-03-03");
    expect(paymentProblem(onBasic, old, "2027-03-15")).toBe("period_changed");
    expect(replacementFor(onBasic, old, "2027-03-15")).toMatchObject({ kind: "renewal", plan: "premium", covers_from: "2027-03-15", total: 1480 });
  });
});

describe("taking a payment back", () => {
  const before = (s: Subscription) => {
    const { paid_until, plan, period, pending_plan, pending_period, pending_from, cancelled_at, renewal_day } = s;
    return { paid_until, plan, period, pending_plan, pending_period, pending_from, cancelled_at, renewal_day };
  };

  it("puts everything back as it was", () => {
    const s = sub({ pending_plan: "basic", cancelled_at: "2027-03-01T00:00:00.000Z", renewal_day: 31 });
    const paid = pay(s, renewal(s, "2027-03-08"), "2027-03-09");
    expect(afterReversal(paid, before(s), "2027-03-10", at("2027-03-10"))).toEqual(s);
  });

  it("an upgrade, after the Basic days would have started: Basic at once, with the open bills still to settle", () => {
    const locked = pay(sub(), renewal(sub(), "2027-03-08", BASIC), "2027-03-09");
    const upgraded = pay(locked, upgrade(locked, "2027-03-10"), "2027-03-10");
    // Before that day the change is simply back.
    expect(afterReversal(upgraded, before(locked), "2027-03-12", at("2027-03-12"))).toEqual(locked);
    const reversedAt = at("2027-03-20");
    const s = afterReversal(upgraded, before(locked), "2027-03-20", reversedAt);
    expect(s).toMatchObject({ plan: "basic", pending_plan: null, pending_from: null, paid_until: "2027-04-14" });
    expect(planAccess(s, reversedAt)).toEqual({ plan: "basic", settleBefore: reversedAt.toISOString() });
  });
});

describe("another end date", () => {
  it("moves a trial's last day along, so it stays a trial", () => {
    const trial = withPaidUntil(sub({ trial_ends_on: "2027-03-14" }), "2027-03-24");
    expect(trial).toMatchObject({ paid_until: "2027-03-24", trial_ends_on: "2027-03-24" });
    expect(renewalDraft(trial, "2027-03-20").kind).toBe("trial_end");
    expect(withPaidUntil(sub(), "2027-03-24").trial_ends_on).toBeNull();
  });
});
