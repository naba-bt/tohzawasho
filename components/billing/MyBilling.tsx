// components/billing/MyBilling.tsx
// A restaurant's own subscription (docs/plans/subscription-plans.md, 8.1 and the sketches in 8.3a): where the plan stands, what there is to
// pay and how, what the plan includes, and the invoices. On a phone in that order; on a wide screen what the plan includes is beside it.
import Link from "next/link";
import { Check, ChevronRight, TriangleAlert } from "lucide-react";
import { CopyButton } from "@/components/billing/CopyButton";
import { MyPlanActions } from "@/components/billing/MyPlanActions";
import { NoticeBox } from "@/components/billing/NoticeBox";
import { INVOICE_STATUS, invoiceTitle, Milestones, PlanPanel, Section } from "@/components/billing/parts";
import { Pill, StatePill } from "@/components/billing/StatePill";
import { timeLeft } from "@/components/billing/standing";
import { Button } from "@/components/ui/shadcn-button";
import { COMPANY } from "@/lib/plans/company";
import { addDays, type Day } from "@/lib/plans/days";
import type { OwnerBilling, OwnerInvoice } from "@/lib/plans/owner-read";
import { PLAN_PRICES } from "@/lib/plans/prices";
import { choiceText, dayText, daysText, nu } from "@/lib/plans/words";
import { cn } from "@/lib/utils";

const IN_BASIC = ["Menu and tables, as many as you need", "QR codes and QR cards", "Guests can call a waiter"];
const IN_PREMIUM = [
  "Everything in Basic",
  "Guests order from their phones, and takeaway",
  "Orders, and the kitchen and bar screens",
  "Payments, split bills and receipts",
  "Accounts for your staff",
  "Reports and the activity log",
];

export default function MyBilling({ billing }: { billing: OwnerBilling }) {
  const { summary, notice, invoices, today } = billing;
  const toPay = invoices.filter((invoice) => invoice.status === "unpaid");
  return (
    <div className="space-y-6">
      {notice && <NoticeBox notice={notice} />}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-6">
          <PlanCard billing={billing} />
          {toPay.length > 0 && <ToPay invoices={toPay} today={today} />}
        </div>
        <Included plan={summary.plan} />
        <Section title="Invoices">
          {invoices.length === 0 ? (
            <p className="px-5 py-6 text-sm text-muted-foreground">No invoices yet.</p>
          ) : (
            <ul className="divide-y">
              {invoices.map((invoice) => (
                <InvoiceRow key={invoice.id} invoice={invoice} />
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
}

// --- the plan and its dates ----------------------------------------------------------------------------------------------

function PlanCard({ billing }: { billing: OwnerBilling }) {
  const { summary, today, enforced, next, invoices } = billing;
  const { state, trial, paidUntil, lastDayOfAccess } = summary;
  const ended = state === "grace" || state === "expired";
  const left = ended && !enforced ? `Your ${trial ? "trial" : "plan"} has ended` : timeLeft(summary, today);
  return (
    <Section title="Your plan" className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)]">
      <PlanPanel summary={summary} />
      <div className="flex min-w-0 flex-col gap-5 p-5 sm:p-6">
        <div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <p className="font-heading text-2xl font-semibold tracking-tight">{left ?? "No end date yet"}</p>
            <StatePill state={state} word={ended && !enforced ? "Ended" : undefined} />
          </div>
          <p className="mt-1 max-w-prose text-pretty text-sm text-muted-foreground">{datesText(summary, enforced)}</p>
        </div>
        {paidUntil !== null && <Milestones today={today} trial={trial} paidUntil={paidUntil} lastDayOfAccess={enforced ? lastDayOfAccess : null} />}
        {paidUntil !== null && (
          <div className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t pt-4 text-sm">
            <p className="min-w-0 flex-1 basis-52">{whatComesNext(summary, next, invoices)}</p>
            <MyPlanActions billing={billing} />
          </div>
        )}
      </div>
    </Section>
  );
}

function datesText({ state, trial, paidUntil, lastDayOfAccess }: OwnerBilling["summary"], enforced: boolean): string {
  if (paidUntil === null || lastDayOfAccess === null) return "You have full access. We tell you before we send your first invoice.";
  const over = state === "grace" || state === "expired";
  const paid = trial ? `Your free trial ${over ? "ended" : "ends"} on ${dayText(paidUntil)}.` : `Paid until ${dayText(paidUntil)}.`;
  return state === "grace" && enforced ? `${paid} Access stops on ${dayText(addDays(lastDayOfAccess, 1))} at 4:00 am.` : paid;
}

function whatComesNext({ coming, cancelled, trial, paidUntil }: OwnerBilling["summary"], next: OwnerBilling["next"], invoices: OwnerInvoice[]): string {
  if (coming?.paid) return `${choiceText(coming)} from ${dayText(coming.from)}, already paid.`;
  if (cancelled && paidUntil !== null) return `Cancelled: it ends on ${dayText(paidUntil)} and does not renew.`;
  const price = nu(PLAN_PRICES[next.plan][next.period]).replace(" ", "\u00a0"); // "Nu." stays with its amount
  if (coming) return `Changes to ${choiceText(coming)} on ${dayText(coming.from)}, ${price}.`;
  const waiting = invoices.some((invoice) => invoice.status === "unpaid" && (invoice.kind === "renewal" || invoice.kind === "trial_end"));
  if (waiting) return `${trial ? "Goes on" : "Renews"} as ${choiceText(next)} when the invoice is paid.`;
  return `${trial ? "After the trial" : "Next renewal"}: ${choiceText(next)}, ${price}.`;
}

// --- what there is to pay ------------------------------------------------------------------------------------------------

function ToPay({ invoices, today }: { invoices: OwnerInvoice[]; today: Day }) {
  const payable = invoices.some((invoice) => !invoice.outdated);
  return (
    <Section title={invoices.length === 1 ? "Invoice to pay" : "Invoices to pay"}>
      <ul className="divide-y">
        {invoices.map((invoice) => (
          <li key={invoice.id} className="space-y-3 p-5 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
              <div className="min-w-0">
                <p className="break-words font-semibold">{invoiceTitle(invoice)}</p>
                {invoice.kind !== "correction" && <p className="mt-0.5">{daysText(invoice.covers_from, invoice.covers_to)}</p>}
                <p className={cn("mt-0.5 text-muted-foreground", invoice.due_on < today && "font-medium text-status-late-ink")}>Due {dayText(invoice.due_on)}</p>
              </div>
              <p className="font-heading text-2xl font-semibold tabular-nums tracking-tight">{nu(invoice.total)}</p>
            </div>
            {invoice.outdated ? (
              <p className="flex gap-2 rounded-lg bg-status-pay-soft px-3 py-2.5 text-status-pay-ink">
                <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                We are correcting this invoice. Please wait for the new one before you pay.
              </p>
            ) : (
              <>
                {invoice.kind === "upgrade" && <p>You have Premium for these days once we have recorded the payment.</p>}
                <p className="flex flex-wrap items-center gap-x-2">
                  <span className="text-muted-foreground">Payment reference</span>
                  <span className="flex items-center gap-1 font-semibold tabular-nums">
                    {invoice.number}
                    <CopyButton value={invoice.number} label="the payment reference" />
                  </span>
                </p>
              </>
            )}
            <Button asChild size="sm" variant="outline">
              <Link href={`/invoice/${invoice.id}`}>
                View or print<span className="sr-only"> invoice {invoice.number}</span>
              </Link>
            </Button>
          </li>
        ))}
      </ul>
      {payable && <HowToPay />}
    </Section>
  );
}

function HowToPay() {
  return (
    <div className="space-y-3 border-t bg-copper-50 p-5 text-sm">
      <h3 className="font-semibold">How to pay</h3>
      {COMPANY.bankAccounts.length === 0 ? (
        <p>Ask us for our bank details. Please give the payment reference with your payment.</p>
      ) : (
        <>
          <ul className="space-y-3">
            {COMPANY.bankAccounts.map((account) => (
              <li key={account.accountNumber}>
                <span className="block text-muted-foreground">{account.bank}</span>
                <span className="block break-words">{account.accountName}</span>
                <span className="flex items-center gap-1 font-semibold tabular-nums">
                  {account.accountNumber}
                  <CopyButton value={account.accountNumber} label={`the ${account.bank} account number`} />
                </span>
              </li>
            ))}
          </ul>
          <p className="text-pretty">Transfer the amount and give the payment reference. We record it when it arrives, and your plan goes on from there.</p>
        </>
      )}
    </div>
  );
}

// --- what the plan includes ----------------------------------------------------------------------------------------------

function Included({ plan }: { plan: OwnerBilling["summary"]["plan"] }) {
  const premium = plan === "premium";
  return (
    <aside className="xl:row-span-2">
      <Section title="Your plan includes" className="p-5 text-sm">
        <ul className="space-y-2.5">
          {(premium ? IN_PREMIUM : IN_BASIC).map((feature) => (
            <li key={feature} className="flex gap-2.5">
              <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-status-ready-dot" />
              {feature}
            </li>
          ))}
        </ul>
        {!premium && (
          <p className="mt-4 text-pretty border-t pt-4 text-muted-foreground">
            <span className="font-semibold text-foreground">Premium adds</span> orders and ordering from guests&apos; phones, the kitchen and bar screens, payments
            and receipts, accounts for your staff, reports and the activity log.
          </p>
        )}
      </Section>
    </aside>
  );
}

// --- all invoices --------------------------------------------------------------------------------------------------------

function InvoiceRow({ invoice }: { invoice: OwnerInvoice }) {
  const { word, colour } = INVOICE_STATUS[invoice.status];
  const { payment } = invoice;
  return (
    <li>
      <Link
        href={`/invoice/${invoice.id}`}
        className="group flex items-center gap-3 px-5 py-4 text-sm transition-colors hover:bg-copper-50 focus-visible:bg-copper-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="break-words font-semibold">{invoiceTitle(invoice)}</span>
            <Pill className={colour}>{word}</Pill>
          </span>
          <span className="mt-0.5 block text-muted-foreground">
            {invoice.number}
            {payment ? `, paid ${dayText(payment.paidOn)} by ${payment.method}` : invoice.status === "unpaid" && `, due ${dayText(invoice.due_on)}`}
          </span>
        </span>
        <span className={cn("shrink-0 font-semibold tabular-nums", invoice.status === "void" && "text-muted-foreground line-through")}>{nu(invoice.total)}</span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5" />
      </Link>
    </li>
  );
}
