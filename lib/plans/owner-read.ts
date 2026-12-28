// lib/plans/owner-read.ts
// What a restaurant sees of its own subscription (docs/plans/subscription-plans.md, 8.1): the platform's billing page (billing-read.ts)
// with only what is theirs to know. Everything is picked by name, so something added there for the platform (who recorded a
// payment, a note, a reason, an action only we have) never reaches an owner by itself.
import { getPrintedInvoice, getRestaurantBilling, standingOf, type BillingSummary, type InvoiceView, type PaymentView, type PrintedInvoice } from "@/lib/plans/billing-read";
import type { Day } from "@/lib/plans/days";
import { isEnforced } from "@/lib/plans/enforced";
import type { InvoiceDraft, PlanChoice } from "@/lib/plans/invoicing";
import { billingNotice, type BillingNotice } from "@/lib/plans/notice";

type Shown = "id" | "number" | "kind" | "plan" | "period" | "covers_from" | "covers_to" | "amount" | "credit" | "total" | "status" | "issued_on" | "due_on" | "description";
type OwnInvoice = Pick<InvoiceView, Shown> & { payment: Pick<PaymentView, "paidOn" | "method" | "journalNumber"> | null };

const own = (invoice: Omit<InvoiceView, "takenBack" | "quote">): OwnInvoice => ({
  id: invoice.id,
  number: invoice.number,
  kind: invoice.kind,
  plan: invoice.plan,
  period: invoice.period,
  covers_from: invoice.covers_from,
  covers_to: invoice.covers_to,
  amount: invoice.amount,
  credit: invoice.credit,
  total: invoice.total,
  status: invoice.status,
  issued_on: invoice.issued_on,
  due_on: invoice.due_on,
  description: invoice.description,
  payment: invoice.payment && { paidOn: invoice.payment.paidOn, method: invoice.payment.method, journalNumber: invoice.payment.journalNumber },
});

export interface OwnerInvoice extends OwnInvoice {
  /** Open, but it no longer fits the subscription: we replace it, and it is not to be paid as it is. */
  outdated: boolean;
}

export interface OwnerBilling {
  today: Day;
  /** False: nobody loses anything yet, so nothing on the page says that access stops (section 12.9). */
  enforced: boolean;
  summary: BillingSummary;
  /** The plan and period the next renewal is for: what its invoice says once there is one. */
  next: PlanChoice;
  /** The first day of the renewal they can still choose a plan for. Null: no end date yet, or it is already paid. */
  choosesFrom: Day | null;
  /** The invoice that brings Premium now. Null: nothing to upgrade, or it is already among the invoices to pay. */
  upgrade: InvoiceDraft | null;
  notice: BillingNotice | null;
  /** The newest first. */
  invoices: OwnerInvoice[];
}

export async function getOwnerBilling(businessId: string, now: Date = new Date()): Promise<OwnerBilling | null> {
  const billing = await getRestaurantBilling(businessId, now);
  if (!billing) return null;
  const { summary, offers } = billing;
  const open = billing.invoices.filter((invoice) => invoice.status === "unpaid");
  const renewal = open.find((invoice) => invoice.kind === "renewal" || invoice.kind === "trial_end");
  const upgradeWaits = open.some((invoice) => invoice.kind === "upgrade" && invoice.quote?.ok);
  return {
    today: billing.today,
    enforced: isEnforced(),
    summary,
    next: renewal ? { plan: renewal.plan, period: renewal.period } : billing.next,
    choosesFrom: summary.coming?.paid ? null : (offers.renewal?.covers_from ?? null),
    upgrade: upgradeWaits ? null : offers.upgrade,
    notice: billingNotice(standingOf(billing), isEnforced()),
    invoices: billing.invoices.map((invoice) => ({ ...own(invoice), outdated: invoice.quote !== null && !invoice.quote.ok })),
  };
}

/** An invoice as it is printed. */
export type InvoiceToPrint = OwnInvoice & Pick<PrintedInvoice, "businessId" | "restaurant">;

/** One of the restaurant's own invoices. Another restaurant's is null, like one that does not exist. */
export async function getOwnerInvoice(businessId: string, invoiceId: string): Promise<InvoiceToPrint | null> {
  const invoice = await getPrintedInvoice(invoiceId);
  if (!invoice || invoice.businessId !== businessId) return null;
  return { ...own(invoice), businessId, restaurant: invoice.restaurant };
}
