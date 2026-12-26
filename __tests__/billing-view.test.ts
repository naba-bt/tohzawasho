import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BillingOverview as Overview, BillingRow, InvoiceView, RestaurantBilling as Billing } from "@/lib/plans/billing-read";
import { renewalDraft } from "@/lib/plans/invoicing";
import type { Subscription, SubscriptionState } from "@/lib/plans/state";

// The platform's Billing pages as markup (docs/plans/subscription-plans.md, 6.11 and 8.2): which buttons a person is offered for what.
// What the buttons do is tested on a real database in subscription-billing-db.test.ts.

const may = vi.hoisted(() => ({ manage: true }));
vi.mock("@/components/AuthProvider", () => ({ useCan: () => may.manage }));
vi.mock("@/lib/actions/billing/actions", () => ({}));

const { default: RestaurantBilling } = await import("@/components/billing/RestaurantBilling");
const { default: BillingOverview } = await import("@/components/billing/BillingOverview");

const TODAY = "2027-03-09";
const SUB: Subscription = {
  plan: "premium", period: "monthly", paid_until: "2027-03-14", trial_ends_on: null, grace_days: 7, pending_plan: null, pending_period: null,
  pending_from: null, cancelled_at: null, basic_since: null, renewal_day: null,
};
const DRAFT = renewalDraft(SUB, TODAY);
const invoice = (over: Partial<InvoiceView> = {}): InvoiceView => ({
  ...DRAFT, id: "i1", number: "TZS-2027-0001", status: "unpaid", issued_on: "2027-03-08", void_reason: null, description: null, payment: null, takenBack: [],
  quote: { ok: true, paidUntil: "2027-04-14", change: null }, ...over,
});
const billing = (over: Partial<Billing> = {}): Billing => ({
  businessId: "b1",
  today: TODAY,
  restaurant: { name: "Momo House", email: "momo@example.test", phone: null, location: "Thimphu", suspended: false },
  summary: { plan: "premium", period: "monthly", state: "due_soon", trial: false, paidUntil: "2027-03-14", lastDayOfAccess: "2027-03-21", coming: null, cancelled: false },
  next: { plan: "premium", period: "monthly" },
  offers: { renewal: DRAFT, upgrade: null, upgradeToNewPeriod: null },
  invoices: [],
  endDateChanges: [],
  ...over,
});
const html = (page: Billing) => renderToStaticMarkup(createElement(RestaurantBilling, { billing: page }));
/** The buttons by their name, the first text in them: one in the Manage list has its hint after it. */
const buttons = (page: Billing) =>
  [...html(page).matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].split(/<[^>]+>/).filter(Boolean)[0]);
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

beforeEach(() => {
  may.manage = true;
});

describe("one restaurant's billing page", () => {
  it("offers whoever manages subscriptions what applies now", () => {
    expect(buttons(billing())).toEqual(["Issue renewal invoice", "Change the next plan", "Change the end date", "Other invoice"]);
    // One renewal at a time; a Basic restaurant can be upgraded.
    expect(buttons(billing({ invoices: [invoice()], offers: { renewal: DRAFT, upgrade: DRAFT, upgradeToNewPeriod: null } }))).toEqual([
      "Upgrade to Premium", "Change the next plan", "Change the end date", "Other invoice", "Record payment", "Cancel invoice",
    ]);
  });

  it("shows whoever may only look the invoices and no button at all", () => {
    may.manage = false;
    const page = billing({ invoices: [invoice()] });
    expect(buttons(page)).toEqual([]);
    expect(html(page)).toContain("TZS-2027-0001");
  });

  it("an invoice that can no longer be paid says why and is replaced, never paid", () => {
    const stale = invoice({ quote: { ok: false, problem: "The paid days have changed since this invoice was issued", replacement: DRAFT } });
    expect(html(billing({ invoices: [stale] }))).toContain("The paid days have changed since this invoice was issued");
    expect(buttons(billing({ invoices: [stale] }))).toContain("Replace");
    expect(buttons(billing({ invoices: [stale] }))).not.toContain("Record payment");
    // Nothing to put in its place: it can only be cancelled.
    const useless = invoice({ quote: { ok: false, problem: "Already on Premium", replacement: null } });
    expect(buttons(billing({ invoices: [useless] })).slice(-1)).toEqual(["Cancel invoice"]);
    expect(buttons(billing({ invoices: [useless] }))).not.toContain("Replace");
  });

  it("a paid invoice can only have its payment taken back, a cancelled one nothing", () => {
    const payment = { id: "p1", paidOn: TODAY, method: "mBOB", journalNumber: "123", amount: 1480, note: null, recordedBy: "admin@example.test", reversalReason: null };
    const paid = billing({ invoices: [invoice({ status: "paid", quote: null, payment })] });
    expect(buttons(paid).slice(-1)).toEqual(["Take back payment"]);
    expect(html(paid)).toContain("Paid on 9 Mar 2027 by mBOB, journal 123.");
    const cancelled = billing({ invoices: [invoice({ status: "void", quote: null, void_reason: "The end date was changed" })] });
    expect(buttons(cancelled)).toEqual(["Issue renewal invoice", "Change the next plan", "Change the end date", "Other invoice"]);
    expect(html(cancelled)).toContain("The end date was changed");
  });

  it("without an end date only that can be set; a renewal already paid locks the next plan", () => {
    const open = billing({
      summary: { plan: "premium", period: "monthly", state: "active", trial: false, paidUntil: null, lastDayOfAccess: null, coming: null, cancelled: false },
      offers: { renewal: null, upgrade: null, upgradeToNewPeriod: null },
    });
    expect(buttons(open)).toEqual(["Set end date", "Other invoice"]);
    const locked = billing({ summary: { ...billing().summary, coming: { plan: "basic", period: "monthly", from: "2027-03-15", paid: true } } });
    expect(buttons(locked)).not.toContain("Change the next plan");
    expect(html(locked)).toContain("Basic, monthly from 15 Mar 2027, already paid.");
  });

  it("says how long it still has, today included, and never calls a free trial paid", () => {
    const says = (state: SubscriptionState, today: string, trial = false) => text(html(billing({ today, summary: { ...billing().summary, state, trial } })));
    expect(says("due_soon", "2027-03-09")).toContain("6 days left Paid until 14 Mar 2027.");
    expect(says("due_soon", "2027-03-14")).toContain("Last paid day Paid until 14 Mar 2027.");
    expect(says("grace", "2027-03-15")).toContain("7 days of grace left Paid until 14 Mar 2027. Access ends after 21 Mar 2027.");
    expect(says("grace", "2027-03-21")).toContain("Last day of grace");
    expect(says("expired", "2027-03-25")).toContain("No access since 22 Mar 2027 Paid until 14 Mar 2027.");
    const trial = says("trial", "2027-03-01", true) + says("due_soon", "2027-03-14", true) + says("grace", "2027-03-16", true);
    expect(trial).toContain("14 days left in the trial The free trial ends on 14 Mar 2027.");
    expect(trial).toContain("Last day of the trial");
    expect(trial).toContain("The free trial ended on 14 Mar 2027. Access ends after 21 Mar 2027.");
    expect(trial).not.toContain("Paid until");
  });
});

describe("the list of restaurants", () => {
  it("says for each what is paid, what is open and what is coming", () => {
    const row = (over: Partial<BillingRow>): BillingRow => ({
      ...billing().summary, businessId: "b1", name: "Momo House", suspended: false, isTest: false, openTotal: 0, openCount: 0, openDue: null, ...over,
    });
    const overview: Overview = {
      today: TODAY,
      rows: [
        row({ openTotal: 1480, openCount: 1, openDue: "2027-03-14", coming: { plan: "basic", period: "monthly", from: "2027-03-15", paid: false } }),
        row({ businessId: "b2", name: "Druk Cafe", paidUntil: null, lastDayOfAccess: null, state: "active", suspended: true }),
      ],
      notStarted: ["New Place"],
      counts: { states: { trial: 0, active: 1, due_soon: 1, grace: 0, expired: 0 }, openTotal: 1480, openCount: 1, collectedThisMonth: 2960 },
    };
    const list = text(renderToStaticMarkup(createElement(BillingOverview, { overview })));
    expect(list).toContain("Momo House Due soon Premium, monthly Basic, monthly from 15 Mar 2027");
    expect(list).toContain("14 Mar 2027 6 days left Nu. 1,480.00 due 14 Mar 2027");
    expect(list).toContain("Druk Cafe Suspended Active Premium, monthly No end date Nothing");
    expect(list).toContain("Collected this month Nu. 2,960.00 Nu. 1,480.00 to pay on 1 invoice");
    expect(list).toContain("2 All 0 Trial 1 Active 1 Due soon 0 Grace 0 Expired");
    expect(list).toContain("nothing to bill: New Place.");
  });
});
