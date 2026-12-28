import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { adminNavGroups, navForPlan, ownerNavGroups, type NavGroup } from "@/lib/owner/pages";
import type { BillingSummary, Standing } from "@/lib/plans/billing-read";
import { billingNotice, settleNotice, shownOnEveryPage } from "@/lib/plans/notice";
import type { OwnerBilling, OwnerInvoice } from "@/lib/plans/owner-read";
import { upgradeDraft } from "@/lib/plans/invoicing";
import type { EffectivePlan } from "@/lib/plans/state";

const may = vi.hoisted(() => ({ change: true }));
vi.mock("@/components/AuthProvider", () => ({ useCan: () => may.change }));
vi.mock("@/lib/actions/subscription/actions", () => ({}));
const { default: MyBilling } = await import("@/components/billing/MyBilling");
beforeEach(() => {
  may.change = true;
});

// What a restaurant reads about its own subscription (docs/plans/subscription-plans.md, 8.1, 8.3 and 8.4): the reminder in every state, the
// Billing page, and the sidebar by plan. The rows behind it are in subscription-billing-db.test.ts.

const SUMMARY: BillingSummary = { plan: "premium", period: "monthly", state: "due_soon", trial: false, paidUntil: "2027-03-14", lastDayOfAccess: "2027-03-21", coming: null, cancelled: false };
const RENEWAL = { number: "TZS-2027-0012", total: 1480 };
const standing = (over: Partial<BillingSummary> = {}, today = "2027-03-09", renewal: Standing["renewal"] = RENEWAL): Standing => ({ today, summary: { ...SUMMARY, ...over }, renewal });
const says = (at: Standing, enforced = true) => {
  const notice = billingNotice(at, enforced);
  return notice && [notice.kind, notice.late, [notice.text, notice.ask].filter(Boolean).join(" ")];
};

describe("the reminder", () => {
  it("before the end: a trial ends, a plan renews the day after its last paid day", () => {
    expect(says(standing())).toEqual(["due_soon", false, "Your plan renews on 15 Mar 2027. Pay invoice TZS-2027-0012 (Nu. 1,480.00)."]);
    expect(says(standing({ trial: true }))).toEqual(["trial", false, "Your free trial ends on 14 Mar 2027. Pay invoice TZS-2027-0012 (Nu. 1,480.00) to keep using Toh Zawa Sho."]);
    expect(says(standing({}, "2027-03-09", null))).toEqual(["due_soon", false, "Your plan renews on 15 Mar 2027."]);
  });

  it("in the days of grace: how many are left, today included", () => {
    expect(says(standing({ state: "grace" }, "2027-03-18"))).toEqual(["grace", true, "Your plan ended on 14 Mar 2027. Pay invoice TZS-2027-0012 (Nu. 1,480.00) within 4 days to keep access."]);
    expect(says(standing({ state: "grace" }, "2027-03-21", null))).toEqual(["grace", true, "Your plan ended on 14 Mar 2027. Pay today to keep access."]);
  });

  it("after the end: access stopped the day after the last one with access, and how it opens again", () => {
    expect(says(standing({ state: "expired" }, "2027-03-30"))).toEqual([
      "ended",
      true,
      "Your plan ended on 14 Mar 2027. Access stopped on 22 Mar 2027. Your menu, tables and records are safe. Pay invoice TZS-2027-0012 (Nu. 1,480.00) to reopen.",
    ]);
    expect(says(standing({ state: "expired", cancelled: true, lastDayOfAccess: "2027-03-14" }, "2027-03-30", null))?.[2]).toContain("Access stopped on 15 Mar 2027.");
  });

  it("cancelled: only when it ends, until it has", () => {
    expect(says(standing({ state: "active", cancelled: true, lastDayOfAccess: "2027-03-14" }, "2027-03-01", null))).toEqual(["cancelled", false, "Your subscription ends on 14 Mar 2027."]);
  });

  it("nothing while the plan runs, or has no end date", () => {
    expect(says(standing({ state: "active" }, "2027-02-20", null))).toBeNull();
    expect(says(standing({ state: "active", paidUntil: null, lastDayOfAccess: null }))).toBeNull();
  });

  it("never says that access stops while the plans are not enforced, and only a coming end is shown on every page", () => {
    for (const state of ["grace", "expired"] as const) {
      const notice = billingNotice(standing({ state }, "2027-04-30"), false)!;
      expect(`${notice.text} ${notice.ask}`).toBe("Your plan ended on 14 Mar 2027. Pay invoice TZS-2027-0012 (Nu. 1,480.00).");
      expect(shownOnEveryPage(notice, false)).toBe(false);
      expect(shownOnEveryPage(notice, true)).toBe(true);
    }
    expect(shownOnEveryPage(billingNotice(standing(), false)!, false)).toBe(true);
    expect(shownOnEveryPage(billingNotice(standing({ trial: true }), false)!, false)).toBe(true);
  });

  it("about open bills after a move to Basic: how many, and until when in Bhutan", () => {
    const until = new Date("2027-04-21T22:00:00Z");
    expect(settleNotice(1, until)).toMatchObject({ text: "You have 1 open bill from before you moved to Basic.", ask: "Settle it before 22 Apr 2027, 4:00 am." });
    expect(settleNotice(3, until)).toMatchObject({ text: "You have 3 open bills from before you moved to Basic.", ask: "Settle them before 22 Apr 2027, 4:00 am." });
  });
});

const invoice = (over: Partial<OwnerInvoice> = {}): OwnerInvoice => ({
  id: "i1", number: "TZS-2027-0012", kind: "renewal", plan: "premium", period: "monthly", covers_from: "2027-03-15", covers_to: "2027-04-14",
  amount: 1480, credit: 0, total: 1480, status: "unpaid", issued_on: "2027-03-08", due_on: "2027-03-14", description: null, payment: null, outdated: false, ...over,
});
const billing = (over: Partial<OwnerBilling> = {}): OwnerBilling => ({
  today: "2027-03-09", enforced: true, summary: SUMMARY, next: { plan: "premium", period: "monthly" }, choosesFrom: "2027-03-15", upgrade: null,
  notice: billingNotice(standing(), true), invoices: [invoice()], ...over,
});
const text = (page: OwnerBilling) => renderToStaticMarkup(createElement(MyBilling, { billing: page })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'");

describe("the Billing page", () => {
  it("due soon: the plan, the invoice to pay with its reference, and how to pay", () => {
    const page = text(billing());
    for (const words of ["Premium", "6 days left", "Due soon", "Invoice to pay", "15 Mar 2027 to 14 Apr 2027", "Payment reference TZS-2027-0012", "How to pay", "Accounts for your staff"]) expect(page).toContain(words);
    expect(page).not.toContain("Premium adds");
  });

  it("Basic: what it includes, and what Premium would add", () => {
    const page = text(billing({ summary: { ...SUMMARY, plan: "basic", state: "active" }, notice: null, invoices: [invoice({ plan: "basic", total: 480, status: "paid", payment: { paidOn: "2027-02-10", method: "mBOB", journalNumber: "1" } })] }));
    for (const words of ["Guests can call a waiter", "Premium adds", "paid 10 Feb 2027 by mBOB"]) expect(page).toContain(words);
    for (const words of ["Accounts for your staff Reports", "to pay", "How to pay"]) expect(page).not.toContain(words);
  });

  it("an invoice we are correcting is not to be paid, and no way to pay it is shown", () => {
    const page = text(billing({ invoices: [invoice({ outdated: true })] }));
    expect(page).toContain("Please wait for the new one before you pay.");
    for (const words of ["Payment reference", "How to pay"]) expect(page).not.toContain(words);
  });

  it("no invoices, no end date, a change that is coming, and one that is cancelled", () => {
    expect(text(billing({ invoices: [], notice: null, summary: { ...SUMMARY, state: "active", paidUntil: null, lastDayOfAccess: null } }))).toMatch(/No end date yet.*No invoices yet\./);
    const coming = { plan: "basic", period: "monthly", from: "2027-03-15", paid: false } as const;
    expect(text(billing({ next: coming, summary: { ...SUMMARY, coming } }))).toContain("Changes to Basic, monthly on 15 Mar 2027, Nu. 480.00.");
    expect(text(billing({ summary: { ...SUMMARY, coming: { ...coming, paid: true } } }))).toContain("Basic, monthly from 15 Mar 2027, already paid.");
    expect(text(billing({ summary: { ...SUMMARY, cancelled: true } }))).toContain("Cancelled: it ends on 14 Mar 2027 and does not renew.");
  });

  it("offers what can be done now, and only to whoever may change the plan", () => {
    const offered = upgradeDraft(
      { plan: "basic", period: "monthly", paid_until: "2027-03-14", trial_ends_on: null, grace_days: 7, pending_plan: null, pending_period: null, pending_from: null, cancelled_at: null, basic_since: null, renewal_day: null },
      "2027-03-09",
    );
    const upgrade = offered.ok ? offered.draft : null;
    const basic = { summary: { ...SUMMARY, plan: "basic" }, next: { plan: "basic", period: "monthly" } } as const;
    const buttons = (over: Partial<OwnerBilling>) => ["Upgrade to Premium", "Stay on Premium", "Change next plan", "Choose your plan"].filter((label) => text(billing({ invoices: [], notice: null, ...over })).includes(label));
    expect(buttons({ ...basic, upgrade })).toEqual(["Upgrade to Premium", "Change next plan"]);
    expect(buttons(basic)).toEqual(["Change next plan"]); // its invoice is already among the ones to pay
    expect(buttons({})).toEqual(["Change next plan"]);
    expect(buttons({ summary: { ...SUMMARY, trial: true, state: "trial" } })).toEqual(["Choose your plan"]);
    expect(buttons({ choosesFrom: null, upgrade })).toEqual(["Stay on Premium"]); // the renewal is paid, and it is for Basic
    expect(buttons({ choosesFrom: null })).toEqual([]);
    expect(buttons({ choosesFrom: null, summary: { ...SUMMARY, state: "active", paidUntil: null, lastDayOfAccess: null } })).toEqual([]);
    may.change = false;
    expect(buttons({ ...basic, upgrade })).toEqual([]);
  });

  it("an upgrade to pay says what paying it brings; a trial goes on, it does not renew", () => {
    expect(text(billing({ invoices: [invoice({ kind: "upgrade" })] }))).toContain("You have Premium for these days once we have recorded the payment.");
    expect(text(billing())).not.toContain("You have Premium for these days");
    const trial = { ...SUMMARY, trial: true };
    expect(text(billing({ summary: trial }))).toContain("Goes on as Premium, monthly when the invoice is paid.");
    expect(text(billing({ summary: trial, invoices: [] }))).toContain("After the trial: Premium, monthly, Nu. 1,480.00.");
  });

  it("in the days of grace it says when access stops, to the hour", () => {
    expect(text(billing({ today: "2027-03-18", summary: { ...SUMMARY, state: "grace" } }))).toContain("Paid until 14 Mar 2027. Access stops on 22 Mar 2027 at 4:00 am.");
  });

  it("says nothing about losing access while the plans are not enforced, in any state", () => {
    for (const state of ["active", "due_soon", "grace", "expired"] as const) {
      for (const trial of [false, true]) {
        const at = standing({ state, trial }, "2027-03-18");
        const over = { today: at.today, summary: at.summary };
        const page = text(billing({ ...over, enforced: false, notice: billingNotice(at, false) }));
        expect(page, state).not.toMatch(/access|of grace left/i);
        if (state === "grace" || state === "expired") expect(page).toMatch(new RegExp(`Your ${trial ? "trial" : "plan"} has ended\\s+Ended\\s`));
        expect(page, state).not.toMatch(/Grace|Expired/);
        expect(text(billing({ ...over, notice: billingNotice(at, true) })), state).toMatch(/last day of access/i);
      }
    }
  });
});

describe("the sidebar by plan", () => {
  const pages = (groups: NavGroup[], plan: EffectivePlan) => navForPlan(groups, plan).flatMap((group) => group.items);

  it("Premium has everything, Basic what it includes, and after the end only Billing and Profile are left", () => {
    const all = ownerNavGroups(true);
    expect(navForPlan(all, "premium")).toEqual(all);
    expect(pages(all, "basic").sort()).toEqual(["billing", "guide", "menu-setup", "profile", "settings", "tables"]);
    expect(pages(all, "none")).toEqual(["billing", "profile"]);
    expect(navForPlan(all, "none").every((group) => group.items.length > 0)).toBe(true); // no heading without a link under it
  });

  it("a restaurant admin has Billing only when the owner allows it", () => {
    const items = (permissions?: string[]) => adminNavGroups(permissions, true).flatMap((group) => group.items);
    expect(items()).not.toContain("billing");
    expect(items(["analytics:view", "audit:view"])).not.toContain("billing");
    expect(items(["billing:view"])).toContain("billing");
  });
});

