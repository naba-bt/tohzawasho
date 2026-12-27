// lib/client/banner-watch.ts
// Keeps the billing reminder right on a page that stays open for days (docs/plans/subscription-plans.md, 8.3). The plan can stay
// Premium all the way from paid to due soon to grace, so watching the plan alone (watchPlan) does not notice these.
import { readStaff } from "@/lib/client/staff-read";
import type { Banner } from "@/lib/plans/banner";

export const BANNER_CHECK_MS = 60_000;

/** What "Hide for today" hides: this reminder, on this day. */
export const hiddenKey = (banner: Banner): string => `${banner.today} ${banner.kind}`;

const same = (a: Banner | null, b: Banner | null): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Calls `onChange` when the server would now show another reminder than the one on the screen: other words, another day, a new one
 * or none. Asks every minute while the page is in front, and at once when it comes back. A read that failed changes nothing.
 * Returns how to stop.
 */
export function watchBanner(shown: () => Banner | null, onChange: () => void): () => void {
  let stopped = false;
  let reading = false; // coming back to the page fires more than one of the events below
  const check = async () => {
    if (reading || document.visibilityState !== "visible") return;
    reading = true;
    const read = await readStaff<{ banner: Banner | null }>("/api/staff/billing-reminder");
    reading = false;
    if (!stopped && read.ok && !same(read.value.banner, shown())) onChange();
  };
  const ask = () => void check();
  const timer = setInterval(ask, BANNER_CHECK_MS);
  window.addEventListener("focus", ask);
  window.addEventListener("online", ask);
  document.addEventListener("visibilitychange", ask);
  return () => {
    stopped = true;
    clearInterval(timer);
    window.removeEventListener("focus", ask);
    window.removeEventListener("online", ask);
    document.removeEventListener("visibilitychange", ask);
  };
}
