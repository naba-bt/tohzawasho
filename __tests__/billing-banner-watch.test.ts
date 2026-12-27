import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BANNER_CHECK_MS, hiddenKey, watchBanner } from "@/lib/client/banner-watch";
import type { Banner } from "@/lib/plans/banner";
import type { Standing } from "@/lib/plans/billing-read";
import { billingNotice, shownOnEveryPage } from "@/lib/plans/notice";
import { subscriptionState, type Subscription } from "@/lib/plans/state";

// The billing reminder on a page that stays open (docs/plans/subscription-plans.md, 8.3): the plan is Premium on every day here, only
// the day and where the subscription stands change. What the server answers is in subscription-enforcement-db.test.ts.

const PAID_UNTIL = "2027-03-14";
const SUBSCRIPTION: Subscription = {
  plan: "premium", period: "monthly", paid_until: PAID_UNTIL, trial_ends_on: null, grace_days: 7, pending_plan: null, pending_period: null,
  pending_from: null, cancelled_at: null, basic_since: null, renewal_day: null,
};
const bannerOn = (today: string): Banner | null => {
  const state = subscriptionState(SUBSCRIPTION, today);
  const summary: Standing["summary"] = { plan: "premium", period: "monthly", state, trial: false, paidUntil: PAID_UNTIL, lastDayOfAccess: "2027-03-21", coming: null, cancelled: false };
  const notice = billingNotice({ today, summary, renewal: null }, true);
  return notice && shownOnEveryPage(notice, true) ? { ...notice, today, opens: true } : null;
};

describe("the reminder on a page that stays open", () => {
  let page: EventTarget & { visibilityState: string };
  let screen: EventTarget;
  let server: () => Promise<Response>;
  let shown: Banner | null;
  let today: string;
  let refreshes: number;
  let stop: () => void;
  const asked = vi.fn();
  const aMinute = () => vi.advanceTimersByTimeAsync(BANNER_CHECK_MS);

  /** The page as it was loaded on `day`. A refresh brings what the server says then, as the layout does. */
  const open = (day: string) => {
    today = day;
    shown = bannerOn(day);
    stop = watchBanner(() => shown, () => {
      refreshes += 1;
      shown = bannerOn(today);
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    page = Object.assign(new EventTarget(), { visibilityState: "visible" });
    screen = new EventTarget();
    refreshes = 0;
    asked.mockClear();
    server = async () => Response.json({ banner: bannerOn(today) });
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", screen);
    vi.stubGlobal("fetch", (path: string) => {
      asked(path);
      return server();
    });
  });
  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("appears when the renewal comes near and turns into the days of grace, while the plan stays Premium", async () => {
    open("2027-03-07");
    await aMinute();
    expect([shown, refreshes]).toEqual([null, 0]);
    today = "2027-03-08";
    await aMinute();
    expect([shown?.kind, refreshes]).toEqual(["due_soon", 1]);
    await aMinute();
    expect(refreshes).toBe(1); // nothing new: the page is left alone
    today = "2027-03-15";
    await aMinute();
    expect([shown?.kind, shown?.late, refreshes]).toEqual(["grace", true, 2]);
  });

  it("goes away when the invoice has been paid", async () => {
    open("2027-03-10");
    server = async () => Response.json({ banner: null });
    await aMinute();
    expect(refreshes).toBe(1);
  });

  it("comes back the next day after it was hidden for today, though it says the same", async () => {
    open("2027-03-09");
    const hidden = hiddenKey(shown!);
    today = "2027-03-10";
    await aMinute();
    expect(shown).toMatchObject({ kind: "due_soon", text: bannerOn("2027-03-09")!.text });
    expect(hiddenKey(shown!)).not.toBe(hidden);
  });

  it("asks nothing while the page is behind another one, and at once when it comes back", async () => {
    open("2027-03-09");
    page.visibilityState = "hidden";
    today = "2027-03-10";
    await vi.advanceTimersByTimeAsync(10 * BANNER_CHECK_MS);
    expect(asked).not.toHaveBeenCalled();
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    screen.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.mock.calls).toEqual([["/api/staff/billing-reminder"]]); // both events, one question
    expect(shown?.today).toBe("2027-03-10");
  });

  it("changes nothing when the server cannot be reached, and asks again a minute later", async () => {
    open("2027-03-09");
    today = "2027-03-10";
    const works = server;
    server = async () => Response.json({ error: "Failed to read the reminder" }, { status: 500 });
    await aMinute();
    server = () => Promise.reject(new TypeError("offline"));
    await aMinute();
    expect(refreshes).toBe(0);
    server = works;
    await aMinute();
    expect(refreshes).toBe(1);
  });

  it("stops with the page, also for an answer still on its way", async () => {
    open("2027-03-09");
    today = "2027-03-10";
    let answer: (response: Response) => void = () => {};
    server = () => new Promise<Response>((resolve) => (answer = resolve));
    await aMinute();
    stop();
    answer(Response.json({ banner: null }));
    await vi.advanceTimersByTimeAsync(5 * BANNER_CHECK_MS);
    expect([asked.mock.calls.length, refreshes]).toEqual([1, 0]);
  });
});
