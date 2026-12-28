// lib/plans/notice.ts
// What the restaurant is told about its subscription, on top of every page and on Billing (docs/plans/subscription-plans.md, 8.3
// and 8.4). Pure: words from where the subscription stands. One wording for both places: the plan ENDS on the last paid day,
// access STOPS some days later.
import type { Standing } from "@/lib/plans/billing-read";
import { addDays, daysCovered } from "@/lib/plans/days";
import { dayText, momentText, nu } from "@/lib/plans/words";

export interface BillingNotice {
  kind: "trial" | "due_soon" | "grace" | "ended" | "cancelled" | "settle";
  /** Red: something has already run out. */
  late: boolean;
  /** What is the matter. Anyone who runs the restaurant may read it. */
  text: string;
  /** What to do about it, with the invoice and its amount: only for whoever may see the subscription. */
  ask: string | null;
}

/**
 * Null when there is nothing to say. While the plans are not enforced nobody loses anything, so nothing here then says that
 * access stops (section 12.9).
 */
export function billingNotice({ today, summary, renewal }: Standing, enforced: boolean): BillingNotice | null {
  const { state, trial, paidUntil, lastDayOfAccess, cancelled } = summary;
  if (paidUntil === null || lastDayOfAccess === null) return null;
  const plan = trial ? "Your free trial" : "Your plan";
  const pay = renewal && `Pay invoice ${renewal.number} (${nu(renewal.total)})`;

  if (state === "expired" && enforced) {
    const text = `${plan} ended on ${dayText(paidUntil)}. Access stopped on ${dayText(addDays(lastDayOfAccess, 1))}. Your menu, tables and records are safe.`;
    return { kind: "ended", late: true, text, ask: pay && `${pay} to reopen.` };
  }
  if (state === "grace" || state === "expired") {
    const days = daysCovered(today, lastDayOfAccess);
    const by = days === 1 ? "today" : `within ${days} days`;
    const ask = enforced ? `${pay ?? "Pay"} ${by} to keep access.` : pay && `${pay}.`;
    return { kind: "grace", late: true, text: `${plan} ended on ${dayText(paidUntil)}.`, ask };
  }
  if (cancelled) return { kind: "cancelled", late: false, text: `Your subscription ends on ${dayText(paidUntil)}.`, ask: null };
  if (state !== "due_soon") return null;
  return trial
    ? { kind: "trial", late: false, text: `${plan} ends on ${dayText(paidUntil)}.`, ask: pay && `${pay} to keep using Toh Zawa Sho.` }
    : { kind: "due_soon", late: false, text: `${plan} renews on ${dayText(addDays(paidUntil, 1))}.`, ask: pay && `${pay}.` };
}

/** After a move to Basic, while bills from before it are still open (section 6.6). */
export function settleNotice(openBills: number, until: Date): BillingNotice {
  const bills = openBills === 1 ? "1 open bill" : `${openBills} open bills`;
  return {
    kind: "settle",
    late: false,
    text: `You have ${bills} from before you moved to Basic.`,
    ask: `Settle ${openBills === 1 ? "it" : "them"} before ${momentText(until)}.`,
  };
}

/** While the plans are not enforced, the pages other than Billing only remind of a trial or a plan that is about to end. */
export const shownOnEveryPage = (notice: BillingNotice, enforced: boolean): boolean => enforced || notice.kind === "trial" || notice.kind === "due_soon";
