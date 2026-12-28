// components/billing/standing.ts
// Where a subscription stands, in the words of the Billing pages. Pure: `today` comes with the data, so the server and the browser
// always say the same.
import type { BillingSummary } from "@/lib/plans/billing-read";
import { addDays, daysCovered, type Day } from "@/lib/plans/days";
import { dayText } from "@/lib/plans/words";

/** "3 days left", today included. Null without an end date. */
export function timeLeft({ state, trial, paidUntil, lastDayOfAccess }: BillingSummary, today: Day): string | null {
  if (paidUntil === null || lastDayOfAccess === null) return null;
  if (state === "expired") return `No access since ${dayText(addDays(lastDayOfAccess, 1))}`;
  if (state === "grace") {
    const days = daysCovered(today, lastDayOfAccess);
    return days === 1 ? "Last day of grace" : `${days} days of grace left`;
  }
  const days = daysCovered(today, paidUntil);
  if (days === 1) return trial ? "Last day of the trial" : "Last paid day";
  return `${days} days left${trial ? " in the trial" : ""}`;
}

/** The dates behind `timeLeft`, in a sentence. */
export function datesText({ state, trial, paidUntil, lastDayOfAccess }: BillingSummary): string {
  if (paidUntil === null || lastDayOfAccess === null) return "The restaurant has full access and gets no invoices. Set an end date to start billing it.";
  const over = state === "grace" || state === "expired";
  const paid = trial ? `The free trial ${over ? "ended on" : "ends on"} ${dayText(paidUntil)}.` : `Paid until ${dayText(paidUntil)}.`;
  return state === "grace" ? `${paid} Access ends after ${dayText(lastDayOfAccess)}.` : paid;
}
