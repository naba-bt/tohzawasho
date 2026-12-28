import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PERMISSION_ROLES, ROLE_SCOPE, type Permission, type Role } from "@/lib/auth/permissions";
import { addDays, addMonths, daysCovered } from "@/lib/plans/days";
import { isEnforced } from "@/lib/plans/enforced";
import { GUEST_ACCESS, PERMISSION_PLAN, planIncludes, planRefusal, type BusinessPermission } from "@/lib/plans/features";
import { PERIODS, PLAN_PRICES, PLANS } from "@/lib/plans/prices";
import { upgradeForDaysLeft, upgradeToNewPeriod } from "@/lib/plans/prorate";
import {
  billingDayStart,
  billingToday,
  effectivePeriod,
  effectivePlan,
  FULL_ACCESS,
  NO_ACCESS,
  periodEnd,
  planAccess,
  subscriptionState,
  type Subscription,
  type SubscriptionState,
} from "@/lib/plans/state";

// The subscription rules without a database (docs/plans/subscription-plans.md, sections 2, 5, 6.5, 9.1 and 12). The tables,
// the trigger and "the two todays agree" are in subscriptions-db.test.ts.

const PAID_UNTIL = "2027-03-14"; // the plan's own example (section 5.3)
const sub = (over: Partial<Subscription> = {}): Subscription => ({
  plan: "premium",
  period: "monthly",
  paid_until: PAID_UNTIL,
  trial_ends_on: null,
  grace_days: 7,
  pending_plan: null,
  pending_period: null,
  pending_from: null,
  cancelled_at: null,
  basic_since: null,
  renewal_day: null,
  ...over,
});
/** The state on each day from `from` to `to`, counted from paid_until. */
const statesAround = (s: Subscription, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => subscriptionState(s, addDays(s.paid_until, from + i)));
const times = (n: number, state: SubscriptionState) => Array<SubscriptionState>(n).fill(state);

describe("calendar days", () => {
  it("adds days and months, using the last day of a shorter month", () => {
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(addMonths("2027-01-15", 1)).toBe("2027-02-15");
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2027-12-31", 2)).toBe("2028-02-29");
    expect(addMonths("2028-02-29", 12)).toBe("2029-02-28");
    expect(addMonths("2027-03-31", -1)).toBe("2027-02-28");
  });

  it("counts both ends of a range", () => {
    expect(daysCovered("2027-03-15", "2027-04-14")).toBe(31);
    expect(daysCovered("2027-03-14", "2027-03-14")).toBe(1);
    expect(daysCovered("2027-03-15", "2027-03-14")).toBe(0);
  });

  it("refuses what is not a day instead of rolling it over", () => {
    for (const bad of ["", "2027-02-30", "2027-13-01", "2027-3-1", "14/03/2027", "2027-03-14T00:00:00Z"]) expect(() => addDays(bad, 1), bad).toThrow(RangeError);
  });
});

describe("billingToday", () => {
  const bhutan = (local: string) => billingToday(new Date(`${local}+06:00`));

  it("starts the day at 04:00 in Bhutan", () => {
    expect(bhutan("2027-03-15T03:59:59")).toBe("2027-03-14");
    expect(bhutan("2027-03-15T04:00:00")).toBe("2027-03-15");
    expect(bhutan("2027-03-15T23:59:59")).toBe("2027-03-15");
  });

  it("does the same at the end of a month and of a year", () => {
    expect(bhutan("2027-03-01T03:59:00")).toBe("2027-02-28");
    expect(bhutan("2028-03-01T03:59:00")).toBe("2028-02-29");
    expect(bhutan("2028-01-01T03:59:00")).toBe("2027-12-31");
    expect(bhutan("2028-01-01T04:00:00")).toBe("2028-01-01");
  });
});

describe("periodEnd", () => {
  it("covers a month or a year, to the day before", () => {
    expect(periodEnd("2027-01-15", "monthly")).toBe("2027-02-14");
    expect(periodEnd("2027-01-31", "monthly")).toBe("2027-02-27"); // section 5.2
    expect(periodEnd("2027-01-15", "yearly")).toBe("2028-01-14");
    expect(periodEnd("2028-02-29", "yearly")).toBe("2029-02-27"); // section 5.2
  });
});

describe("subscriptionState", () => {
  it("puts every day from 10 before to 10 after in exactly one state", () => {
    expect(statesAround(sub(), -10, 10)).toEqual([...times(4, "active"), ...times(7, "due_soon"), ...times(7, "grace"), ...times(3, "expired")]);
  });

  it("follows the plan's example day by day (section 5.3)", () => {
    const on = (day: string) => subscriptionState(sub(), day);
    expect([on("2027-03-07"), on("2027-03-08"), on("2027-03-14"), on("2027-03-15"), on("2027-03-21"), on("2027-03-22")])
      .toEqual(["active", "due_soon", "due_soon", "grace", "grace", "expired"]);
  });

  it("says trial instead of active until something is paid, and changes nothing else", () => {
    const trial = sub({ trial_ends_on: PAID_UNTIL });
    expect(statesAround(trial, -10, 10)).toEqual([...times(4, "trial"), ...times(7, "due_soon"), ...times(7, "grace"), ...times(3, "expired")]);
    expect(subscriptionState(trial, "2027-01-15")).toBe("trial"); // its first day
    const paid = sub({ trial_ends_on: "2027-02-14" });
    expect(subscriptionState(paid, "2027-02-10")).toBe("active"); // paid early, still inside the trial's days
  });

  it("gives a cancelled subscription no grace", () => {
    expect(statesAround(sub({ cancelled_at: "2027-03-01T05:00:00.000Z" }), -10, 10)).toEqual([...times(4, "active"), ...times(7, "due_soon"), ...times(10, "expired")]);
  });

  it("uses the restaurant's own days of grace", () => {
    expect(statesAround(sub({ grace_days: 0 }), 0, 1)).toEqual(["due_soon", "expired"]);
    expect(statesAround(sub({ grace_days: 10 }), 10, 11)).toEqual(["grace", "expired"]);
  });

  it("holds across a short month", () => {
    const feb = sub({ paid_until: "2027-02-27" });
    expect(subscriptionState(feb, "2027-02-20")).toBe("active");
    expect(subscriptionState(feb, "2027-02-21")).toBe("due_soon");
    expect(subscriptionState(feb, "2027-03-06")).toBe("grace");
    expect(subscriptionState(feb, "2027-03-07")).toBe("expired");
  });

  it("leaves a restaurant that has not been moved yet (2099) active and Premium", () => {
    const untouched = sub({ paid_until: "2099-12-31" });
    for (const day of ["2026-12-24", "2030-06-01", "2099-12-24"]) {
      expect(subscriptionState(untouched, day)).toBe("active");
      expect(effectivePlan(untouched, day)).toBe("premium");
    }
  });
});

describe("effectivePlan and effectivePeriod", () => {
  it("is the plan until access ends, then none", () => {
    for (const plan of PLANS) {
      expect(effectivePlan(sub({ plan }), PAID_UNTIL)).toBe(plan);
      expect(effectivePlan(sub({ plan }), "2027-03-21")).toBe(plan);
      expect(effectivePlan(sub({ plan }), "2027-03-22")).toBe("none");
    }
    expect(effectivePlan(sub({ cancelled_at: "2027-03-01T05:00:00.000Z" }), "2027-03-15")).toBe("none");
  });

  it("keeps Premium to its last paid day when a Basic renewal is paid early (section 6.3)", () => {
    const paidEarly = sub({ paid_until: "2027-04-14", pending_plan: "basic", pending_from: "2027-03-15" });
    expect(effectivePlan(paidEarly, "2027-03-09")).toBe("premium");
    expect(effectivePlan(paidEarly, "2027-03-14")).toBe("premium");
    expect(effectivePlan(paidEarly, "2027-03-15")).toBe("basic");
  });

  it("gives the same answer after the daily job has copied the change over", () => {
    const before = sub({ paid_until: "2027-04-14", pending_plan: "basic", pending_period: "yearly", pending_from: "2027-03-15" });
    const after = sub({ paid_until: "2027-04-14", plan: "basic", period: "yearly" });
    for (const day of ["2027-03-15", "2027-04-14", "2027-04-30"]) {
      expect(effectivePlan(before, day)).toBe(effectivePlan(after, day));
      expect(effectivePeriod(before, day)).toBe(effectivePeriod(after, day));
    }
  });

  it("changes nothing for a choice whose renewal is not paid yet", () => {
    const chosen = sub({ pending_plan: "basic", pending_period: "yearly" });
    expect(effectivePlan(chosen, "2027-03-20")).toBe("premium");
    expect(effectivePeriod(chosen, "2027-03-20")).toBe("monthly");
  });

  it("counts the plan and the period each on its own", () => {
    const onlyPeriod = sub({ paid_until: "2028-03-14", pending_period: "yearly", pending_from: "2027-03-15" });
    expect([effectivePlan(onlyPeriod, "2027-03-15"), effectivePeriod(onlyPeriod, "2027-03-15")]).toEqual(["premium", "yearly"]);
    const onlyPlan = sub({ paid_until: "2027-04-14", pending_plan: "basic", pending_from: "2027-03-15" });
    expect([effectivePlan(onlyPlan, "2027-03-15"), effectivePeriod(onlyPlan, "2027-03-15")]).toEqual(["basic", "monthly"]);
  });
});

describe("prices", () => {
  it("are the agreed ones", () => {
    expect(PLAN_PRICES).toEqual({ basic: { monthly: 480, yearly: 4890 }, premium: { monthly: 1480, yearly: 14960 } });
  });
});

describe("upgrading part-way", () => {
  it("charges the difference for the days left", () => {
    expect(upgradeForDaysLeft({ period: "monthly", left: 31, inPeriod: 31 })).toEqual({ ok: true, amount: 1000, credit: 0, total: 1000 });
    expect(upgradeForDaysLeft({ period: "monthly", left: 10, inPeriod: 30 })).toMatchObject({ total: 333 });
    // The plan's example: 9 of 12 months left on a yearly Basic, about Nu. 7,550.
    expect(upgradeForDaysLeft({ period: "yearly", left: 274, inPeriod: 365 })).toMatchObject({ total: 7559 });
  });

  it("charges one day on the last day, and more than a period when the next one is already paid", () => {
    expect(upgradeForDaysLeft({ period: "monthly", left: 1, inPeriod: 31 })).toMatchObject({ total: 32 });
    expect(upgradeForDaysLeft({ period: "monthly", left: 45, inPeriod: 30 })).toMatchObject({ total: 1500 });
  });

  it("charges a new period less what the unused days cost", () => {
    expect(upgradeToNewPeriod("yearly", { period: "monthly", left: 15, inPeriod: 30 })).toEqual({ ok: true, amount: 14960, credit: 240, total: 14720 });
    expect(upgradeToNewPeriod("monthly", { period: "monthly", left: 30, inPeriod: 30 })).toEqual({ ok: true, amount: 1480, credit: 480, total: 1000 });
  });

  it("refuses when nothing is left, and when the credit would cover the whole price", () => {
    for (const left of [0, -1, -8]) {
      expect(upgradeForDaysLeft({ period: "monthly", left, inPeriod: 30 })).toEqual({ ok: false, reason: "no_days_left" });
      expect(upgradeToNewPeriod("yearly", { period: "monthly", left, inPeriod: 30 })).toEqual({ ok: false, reason: "no_days_left" });
    }
    expect(upgradeToNewPeriod("monthly", { period: "yearly", left: 300, inPeriod: 365 })).toEqual({ ok: false, reason: "credit_covers_price" });
  });

  it("never asks for nothing, for a fraction or for a figure that does not add up, on any day of any period", () => {
    for (const period of PERIODS) {
      for (const inPeriod of period === "monthly" ? [28, 29, 30, 31] : [365, 366]) {
        for (let left = 1; left <= inPeriod * 2; left++) {
          for (const charge of [upgradeForDaysLeft({ period, left, inPeriod }), ...PERIODS.map((p) => upgradeToNewPeriod(p, { period, left, inPeriod }))]) {
            if (!charge.ok) continue;
            if (charge.total <= 0 || !Number.isInteger(charge.total) || charge.total !== charge.amount - charge.credit) throw new Error(`${period} ${left}/${inPeriod}: ${JSON.stringify(charge)}`);
          }
        }
      }
    }
  });

  it("does not guess about days that make no sense", () => {
    expect(() => upgradeForDaysLeft({ period: "monthly", left: 1.5, inPeriod: 30 })).toThrow(RangeError);
    expect(() => upgradeForDaysLeft({ period: "monthly", left: 5, inPeriod: 0 })).toThrow(RangeError);
  });
});

describe("which plan a permission needs", () => {
  const permissions = Object.keys(PERMISSION_PLAN) as BusinessPermission[];
  const needing = (needed: string) => permissions.filter((p) => PERMISSION_PLAN[p] === needed).sort();

  it("covers every restaurant permission and no platform one", () => {
    const business = (Object.keys(PERMISSION_ROLES) as Permission[]).filter((p) => ROLE_SCOPE[PERMISSION_ROLES[p][0] as Role] === "business");
    expect([...permissions].sort()).toEqual(business.sort());
  });

  it("keeps Basic to exactly the agreed list; everything else is Premium", () => {
    expect(needing("always")).toEqual(["billing:manage", "billing:view"]);
    expect(needing("basic")).toEqual(["menu:edit", "menu:view", "qr-card:edit", "table:manage", "waiter-call:answer", "waiter-call:configure"]);
  });

  it("lets Premium do everything, Basic its list, and an ended subscription only the billing pages", () => {
    const allowed = (plan: "basic" | "premium" | "none") => permissions.filter((p) => planIncludes(plan, p)).sort();
    expect(allowed("premium")).toEqual([...permissions].sort());
    expect(allowed("basic")).toEqual([...needing("always"), ...needing("basic")].sort());
    expect(allowed("none")).toEqual(needing("always"));
  });
});

describe("what a restaurant may use right now", () => {
  // Premium paid until 14 March, a Basic renewal paid early: Basic from 15 March (section 6.3).
  const downgraded = sub({ paid_until: "2027-04-14", pending_plan: "basic", pending_from: "2027-03-15" });
  const SWITCH = "2027-03-14T22:00:00.000Z"; // 04:00 on 15 March in Bhutan
  const at = (iso: string) => new Date(iso);

  it("starts a billing day at 04:00 in Bhutan, the moment billingToday turns over", () => {
    expect(billingDayStart("2027-03-15").toISOString()).toBe(SWITCH);
    expect(billingToday(billingDayStart("2027-03-15"))).toBe("2027-03-15");
    expect(billingToday(new Date(billingDayStart("2027-03-15").getTime() - 1))).toBe("2027-03-14");
  });

  it("is Premium until the last minute before the switch, then Basic with seven days to settle the bills that were open", () => {
    expect(planAccess(downgraded, at("2027-03-14T21:59:59.999Z"))).toEqual(FULL_ACCESS);
    expect(planAccess(downgraded, at(SWITCH))).toEqual({ plan: "basic", settleBefore: SWITCH });
    expect(planAccess(downgraded, at("2027-03-21T21:59:59.999Z"))).toEqual({ plan: "basic", settleBefore: SWITCH });
    expect(planAccess(downgraded, at("2027-03-21T22:00:00.000Z"))).toEqual({ plan: "basic", settleBefore: null });
  });

  it("goes by the stored moment once the daily job has written the switch down", () => {
    const promoted = sub({ plan: "basic", paid_until: "2027-04-14", basic_since: SWITCH });
    expect(planAccess(promoted, at("2027-03-16T06:00:00Z"))).toEqual({ plan: "basic", settleBefore: SWITCH });
    expect(planAccess(promoted, at("2027-03-25T06:00:00Z"))).toEqual({ plan: "basic", settleBefore: null });
  });

  it("gives nothing to settle to a restaurant that was always on Basic, is on Premium, or has ended", () => {
    const now = at("2027-03-10T06:00:00Z");
    expect(planAccess(sub({ plan: "basic" }), now)).toEqual({ plan: "basic", settleBefore: null });
    expect(planAccess(sub({ basic_since: "2027-03-08T22:00:00.000Z" }), now)).toEqual(FULL_ACCESS); // upgraded again
    expect(planAccess(sub({ plan: "basic", paid_until: "2027-03-01", basic_since: "2027-03-08T22:00:00.000Z" }), now)).toEqual(NO_ACCESS);
  });
});

describe("what the plan refuses", () => {
  const OWNER = "restaurant-owner" as const;
  const basic = { plan: "basic", settleBefore: null } as const;
  const settling = { plan: "basic", settleBefore: "2027-03-14T22:00:00.000Z" } as const;
  const permissions = Object.keys(PERMISSION_PLAN) as BusinessPermission[];
  const allowed = (access: Parameters<typeof planRefusal>[0], role: Role) => permissions.filter((p) => planRefusal(access, role, p) === null).sort();
  const BUSINESS_ROLES = (Object.keys(ROLE_SCOPE) as Role[]).filter((r) => ROLE_SCOPE[r] === "business");

  it("refuses nobody anything on Premium", () => {
    for (const role of BUSINESS_ROLES) expect(allowed(FULL_ACCESS, role), role).toEqual([...permissions].sort());
  });

  it("gives a Basic owner the Basic list, and the staff nothing at all, not even what Basic includes", () => {
    expect(allowed(basic, OWNER)).toEqual(permissions.filter((p) => PERMISSION_PLAN[p] !== "premium").sort());
    for (const role of BUSINESS_ROLES.filter((r) => r !== OWNER)) expect(allowed(basic, role), role).toEqual([]);
    expect(planRefusal(basic, "waiter", "waiter-call:answer")).toBe("not_in_plan");
  });

  it("adds exactly four permissions while open bills can be settled, and only for the owner", () => {
    const extra = allowed(settling, OWNER).filter((p) => !allowed(basic, OWNER).includes(p));
    expect(extra).toEqual(["payment:combine", "payment:record", "receipt:view", "session:write-off"]);
    expect(allowed(settling, "restaurant-admin")).toEqual([]);
  });

  it("leaves only the billing pages once the subscription has ended, and says so", () => {
    expect(allowed(NO_ACCESS, OWNER)).toEqual(["billing:manage", "billing:view"]);
    expect(planRefusal(NO_ACCESS, OWNER, "menu:edit")).toBe("ended");
    expect(planRefusal(NO_ACCESS, "waiter", "order:view")).toBe("ended");
    expect(planRefusal(basic, OWNER, "order:view")).toBe("not_in_plan");
  });

  it("gives guests the menu and the waiter on Basic, and nothing once it has ended", () => {
    expect(GUEST_ACCESS.premium).toEqual({ menu: true, ordering: true, waiterCall: true });
    expect(GUEST_ACCESS.basic).toEqual({ menu: true, ordering: false, waiterCall: true });
    expect(GUEST_ACCESS.none).toEqual({ menu: false, ordering: false, waiterCall: false });
  });
});

describe("the kill switch", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is off unless it says exactly true", () => {
    for (const value of [undefined, "", "false", "1", "TRUE", "on"]) {
      vi.stubEnv("SUBSCRIPTIONS_ENFORCED", value);
      expect(isEnforced(), String(value)).toBe(false);
    }
    vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "true");
    expect(isEnforced()).toBe(true);
  });

  it("is read in one place only", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const at = path.join(dir, name);
        return statSync(at).isDirectory() ? files(at) : /\.tsx?$/.test(name) ? [at] : [];
      });
    const readers = [...["app", "lib", "components"].flatMap(files), "proxy.ts"].filter((f) => /process\.env\W+SUBSCRIPTIONS_ENFORCED/.test(readFileSync(f, "utf8")));
    expect(readers.map((f) => f.replaceAll("\\", "/"))).toEqual(["lib/plans/enforced.ts"]);
  });
});

describe("one source for the plan in force", () => {
  // What is stored is not always what applies today (a renewal paid early starts later), so a file that reads the table must
  // hand the row to effectivePlan / effectivePeriod. Add a file here only when it does, or when it is the payment, the upgrade
  // or the daily job, which write it (section 12.2).
  const MAY_USE_THE_TABLE: string[] = ["lib/plans/billing-read.ts", "lib/plans/billing.ts", "lib/plans/subscription.ts"];

  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const at = path.join(dir, name);
      return statSync(at).isDirectory() ? files(at) : /\.tsx?$/.test(name) ? [at] : [];
    });

  it("no other file touches the subscriptions table", () => {
    const touches = /\bpublic\.subscriptions\b|\b(?:FROM|JOIN|UPDATE|INTO)\s+subscriptions\b|from\(\s*["'`]subscriptions["'`]/i;
    const found = ["app", "lib", "components"].flatMap(files).filter((f) => touches.test(readFileSync(f, "utf8"))).map((f) => f.replaceAll("\\", "/"));
    expect(found).toEqual(MAY_USE_THE_TABLE);
  });
});
