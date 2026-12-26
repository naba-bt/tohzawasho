"use client";
// components/billing/RestaurantBilling.tsx
// One restaurant's subscription, for the platform (docs/plans/subscription-plans.md, 6.11 and 8.2): the plan with its dates and
// the next thing to do, what else can be changed, its invoices with their payments, and the changes of its end date. The buttons
// are only shown to whoever may manage subscriptions; the server checks again. Each opens a dialog in BillingDialogs.tsx that says
// first what it will do.
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUp, CalendarClock, ChevronRight, CircleCheck, FileCheck2, FileClock, FilePlus2, FileX2, Mail, MapPin, Phone, Repeat, TriangleAlert, Undo2, type LucideIcon } from "lucide-react";
import { useCan } from "@/components/AuthProvider";
import {
  CancelInvoiceDialog,
  EndDateDialog,
  IssueRenewalDialog,
  NextPlanDialog,
  OtherInvoiceDialog,
  RecordPaymentDialog,
  ReplaceInvoiceDialog,
  TakeBackEndDateDialog,
  TakeBackPaymentDialog,
  UpgradeDialog,
} from "@/components/billing/BillingDialogs";
import { Pill, QUIET_PILL, RestaurantMark, StatePill } from "@/components/billing/StatePill";
import { datesText, timeLeft } from "@/components/billing/standing";
import { Button } from "@/components/ui/shadcn-button";
import type { EndDateChangeView, InvoiceView, PaymentView, RestaurantBilling as Billing } from "@/lib/plans/billing-read";
import { addDays, daysCovered, type Day } from "@/lib/plans/days";
import type { InvoiceDraft } from "@/lib/plans/invoicing";
import { PLAN_PRICES } from "@/lib/plans/prices";
import { dueSoonFrom } from "@/lib/plans/state";
import { choiceText, dayText, daysText, KIND_NAMES, nu, PLAN_NAMES } from "@/lib/plans/words";
import { cn } from "@/lib/utils";

/** A dialog keeps the figures it was opened with: they are what is confirmed, also when the page behind it is read again. */
type Open =
  | { what: "renewal"; draft: InvoiceDraft }
  | { what: "upgrade"; offers: Billing["offers"] }
  | { what: "next" | "end" | "other" }
  | { what: "pay" | "replace" | "cancel"; invoice: InvoiceView }
  | { what: "takeBack"; invoice: InvoiceView; payment: PaymentView }
  | { what: "takeBackEnd"; change: EndDateChangeView };
type OpenDialog = (dialog: Open) => void;

export default function RestaurantBilling({ billing }: { billing: Billing }) {
  const canManage = useCan("platform:billing.manage");
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  const { restaurant, summary, invoices, endDateChanges } = billing;

  return (
    <>
      <header className="flex items-start gap-4">
        <RestaurantMark name={restaurant.name} className="size-14 rounded-2xl text-lg max-sm:hidden" />
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h1 className="min-w-0 break-words text-2xl font-semibold tracking-tight">{restaurant.name}</h1>
            <StatePill state={summary.state} />
            {restaurant.suspended && <Pill className={QUIET_PILL}>Suspended</Pill>}
          </div>
          <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
            {restaurant.location && <Contact icon={MapPin}>{restaurant.location}</Contact>}
            <Contact icon={Mail} href={`mailto:${restaurant.email}`}>
              {restaurant.email}
            </Contact>
            {restaurant.phone && (
              <Contact icon={Phone} href={`tel:${restaurant.phone}`}>
                {restaurant.phone}
              </Contact>
            )}
          </ul>
        </div>
      </header>

      <div className={cn("grid items-start gap-6", canManage && "xl:grid-cols-[minmax(0,1fr)_19rem]")}>
        <Subscription billing={billing} canManage={canManage} open={setOpen} />

        {canManage && <Manage billing={billing} open={setOpen} />}

        <div className="space-y-6">
          <Section title="Invoices">
            {invoices.length === 0 ? (
              <NoInvoices summary={summary} />
            ) : (
              <ul className="divide-y">
                {invoices.map((invoice) => (
                  <InvoiceItem key={invoice.id} invoice={invoice} today={billing.today} canManage={canManage} open={setOpen} />
                ))}
              </ul>
            )}
          </Section>

          {endDateChanges.length > 0 && (
            <Section title="Changes of the end date">
              <ul className="divide-y">
                {endDateChanges.map((change) => (
                  <EndDateItem key={change.id} change={change} canManage={canManage} open={setOpen} />
                ))}
              </ul>
            </Section>
          )}
        </div>
      </div>

      {open?.what === "renewal" && <IssueRenewalDialog businessId={billing.businessId} draft={open.draft} onClose={close} />}
      {open?.what === "upgrade" && <UpgradeDialog businessId={billing.businessId} offers={open.offers} onClose={close} />}
      {open?.what === "next" && <NextPlanDialog billing={billing} onClose={close} />}
      {open?.what === "end" && <EndDateDialog billing={billing} onClose={close} />}
      {open?.what === "other" && <OtherInvoiceDialog businessId={billing.businessId} onClose={close} />}
      {open?.what === "pay" && <RecordPaymentDialog invoice={open.invoice} today={billing.today} onClose={close} />}
      {open?.what === "replace" && <ReplaceInvoiceDialog invoice={open.invoice} onClose={close} />}
      {open?.what === "cancel" && <CancelInvoiceDialog invoice={open.invoice} onClose={close} />}
      {open?.what === "takeBack" && <TakeBackPaymentDialog invoice={open.invoice} payment={open.payment} onClose={close} />}
      {open?.what === "takeBackEnd" && <TakeBackEndDateDialog change={open.change} onClose={close} />}
    </>
  );
}

function Contact({ icon: Icon, href, children }: { icon: LucideIcon; href?: string; children: string }) {
  return (
    <li className="flex min-w-0 items-center gap-1.5">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      {href ? (
        <a href={href} className="min-w-0 break-words underline-offset-4 hover:text-foreground hover:underline">
          {children}
        </a>
      ) : (
        <span className="min-w-0 break-words">{children}</span>
      )}
    </li>
  );
}

// --- the plan and its dates ----------------------------------------------------------------------------------------------

/** The plan on the left, copper for Premium; on the right how long it still runs and the one thing to do next. */
function Subscription({ billing, canManage, open }: { billing: Billing; canManage: boolean; open: OpenDialog }) {
  const { summary, invoices, today } = billing;
  const { renewal } = billing.offers;
  const premium = summary.plan === "premium";
  const waiting = invoices.find((i) => i.status === "unpaid" && (i.kind === "renewal" || i.kind === "trial_end"));
  return (
    <Section title="Subscription" className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)]">
      <div
        className={cn(
          "relative flex flex-col p-5 sm:p-6",
          premium ? "bg-gradient-to-br from-copper-800 to-copper-950 text-white" : "bg-copper-100 text-copper-900",
        )}
      >
        {premium && <span aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(90%_80%_at_100%_100%,rgb(199_136_83/0.35),transparent_60%)]" />}
        <p className="relative text-sm font-medium opacity-85">Plan</p>
        <p className="relative font-heading text-3xl font-semibold tracking-tight">{PLAN_NAMES[summary.plan]}</p>
        <p className="relative pt-3 text-sm lg:mt-auto lg:pt-8">
          <span className="font-semibold tabular-nums">{nu(PLAN_PRICES[summary.plan][summary.period])}</span>
          <span className="opacity-85"> a {summary.period === "monthly" ? "month" : "year"}</span>
        </p>
      </div>

      <div className="flex min-w-0 flex-col gap-5 p-5 sm:p-6">
        <div>
          <p className="font-heading text-2xl font-semibold tracking-tight">{timeLeft(summary, today) ?? "No end date yet"}</p>
          <p className="mt-1 max-w-prose text-pretty text-sm text-muted-foreground">{datesText(summary)}</p>
        </div>
        {summary.paidUntil !== null && summary.lastDayOfAccess !== null && (
          <Milestones today={today} trial={summary.trial} paidUntil={summary.paidUntil} lastDayOfAccess={summary.lastDayOfAccess} />
        )}
        {(summary.paidUntil !== null || canManage) && (
          <div className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t pt-4 text-sm">
            {summary.paidUntil !== null && <p className="min-w-0 flex-1 basis-52">{whatComesNext(billing, waiting)}</p>}
            {canManage && summary.paidUntil === null && <Button onClick={() => open({ what: "end" })}>Set end date</Button>}
            {canManage && renewal && !waiting && (
              // The main thing to do only when the paid days are nearly over: right after a payment it would invite a second one.
              <Button variant={summary.state === "active" ? "outline" : "default"} onClick={() => open({ what: "renewal", draft: renewal })} className="max-sm:w-full">
                Issue renewal invoice
              </Button>
            )}
          </div>
        )}
      </div>
    </Section>
  );
}

function whatComesNext({ summary, next }: Billing, waiting: InvoiceView | undefined): string {
  const { coming } = summary;
  if (coming?.paid) return `${choiceText(coming)} from ${dayText(coming.from)}, already paid.`;
  if (waiting) return `The renewal invoice ${waiting.number} is waiting for payment.`;
  return `Next renewal: ${choiceText(next)}, ${nu(PLAN_PRICES[next.plan][next.period])}.`;
}

/** The three days that matter, on a line that fills up as they pass. */
function Milestones({ today, trial, paidUntil, lastDayOfAccess }: { today: Day; trial: boolean; paidUntil: Day; lastDayOfAccess: Day }) {
  const steps = [
    { label: "Time to renew", day: dueSoonFrom({ paid_until: paidUntil }) },
    { label: trial ? "Trial ends" : "Paid until", day: paidUntil },
    ...(lastDayOfAccess > paidUntil ? [{ label: "Access ends", day: lastDayOfAccess }] : []),
  ];
  return (
    <ol className="flex">
      {steps.map((step, i) => {
        const following = steps[i + 1];
        const reached = today >= step.day;
        const filled = following ? Math.min(1, Math.max(0, (daysCovered(step.day, today) - 1) / (daysCovered(step.day, following.day) - 1))) : 0;
        return (
          <li key={step.label} className={cn("min-w-0", following && "flex-1")}>
            <span aria-hidden className="flex h-3 items-center">
              <span className={cn("size-3 shrink-0 rounded-full border-2", reached ? "border-primary-strong bg-primary-strong" : "border-copper-200 bg-card")} />
              {following && (
                <span className="h-0.5 flex-1 bg-copper-200">
                  <span className="block h-full origin-left bg-primary-strong" style={{ transform: `scaleX(${filled})` }} />
                </span>
              )}
            </span>
            <span className="mt-2 block pr-2 text-xs text-muted-foreground">{step.label}</span>
            <span className="block pr-2 text-sm font-medium tabular-nums">{dayText(step.day)}</span>
          </li>
        );
      })}
    </ol>
  );
}

// --- what else can be done -----------------------------------------------------------------------------------------------

function Manage({ billing, open }: { billing: Billing; open: OpenDialog }) {
  const { summary, offers, next } = billing;
  return (
    <aside aria-label="Manage" className="space-y-2 xl:row-span-2">
      <h2 className="text-base font-semibold">Manage</h2>
      <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-sm">
        {(offers.upgrade || offers.upgradeToNewPeriod) && (
          <ManageItem icon={ArrowUp} title="Upgrade to Premium" hint={upgradeHint(offers)} onClick={() => open({ what: "upgrade", offers })} />
        )}
        {/* A renewal that is already paid brings its own plan; until it has started there is nothing to choose. */}
        {summary.paidUntil !== null && !summary.coming?.paid && (
          <ManageItem icon={Repeat} title="Change the next plan" hint={`Renews as ${choiceText(next)}`} onClick={() => open({ what: "next" })} />
        )}
        {summary.paidUntil !== null && (
          <ManageItem icon={CalendarClock} title="Change the end date" hint="Give days or fix a mistake" onClick={() => open({ what: "end" })} />
        )}
        <ManageItem icon={FilePlus2} title="Other invoice" hint="Besides the subscription" onClick={() => open({ what: "other" })} />
      </ul>
    </aside>
  );
}

function upgradeHint({ upgrade, upgradeToNewPeriod }: Billing["offers"]): string {
  if (upgrade?.kind === "upgrade") return `${nu(upgrade.total)} for the days left`;
  const full = upgrade ?? upgradeToNewPeriod;
  return full ? `${nu(full.total)} for a new ${full.period === "yearly" ? "year" : "month"}` : "";
}

function ManageItem({ icon: Icon, title, hint, onClick }: { icon: LucideIcon; title: string; hint: string; onClick: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="group flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors duration-150 hover:bg-copper-50 focus-visible:bg-copper-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-copper-100"
      >
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg bg-copper-50 text-primary-ink transition-colors group-hover:bg-copper-100">
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{title}</span>
          <span className="block text-xs text-muted-foreground">{hint}</span>
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5" />
      </button>
    </li>
  );
}

// --- invoices ------------------------------------------------------------------------------------------------------------

const INVOICE_STATUS: Record<InvoiceView["status"], { word: string; colour: string; icon: LucideIcon }> = {
  unpaid: { word: "Unpaid", colour: "bg-status-pay-soft text-status-pay-ink", icon: FileClock },
  paid: { word: "Paid", colour: "bg-status-ready-soft text-status-ready-ink", icon: FileCheck2 },
  void: { word: "Cancelled", colour: QUIET_PILL, icon: FileX2 },
};

function InvoiceItem({ invoice, today, canManage, open }: { invoice: InvoiceView; today: Day; canManage: boolean; open: OpenDialog }) {
  const { quote, payment } = invoice;
  const { word, colour, icon: Icon } = INVOICE_STATUS[invoice.status];
  const unpaid = invoice.status === "unpaid";
  const overdue = unpaid && invoice.due_on < today;
  const title = invoice.kind === "correction" ? invoice.description : `${KIND_NAMES[invoice.kind]}: ${choiceText(invoice)}`;
  return (
    <li className="flex gap-3.5 px-4 py-4 text-sm sm:px-5 sm:py-5">
      <span aria-hidden className={cn("grid size-10 shrink-0 place-items-center rounded-xl max-sm:hidden", colour)}>
        <Icon className="size-[1.125rem]" />
      </span>
      <div className="min-w-0 flex-1 space-y-3">
        <div>
          <div className="flex items-start justify-between gap-4">
            <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 break-words font-semibold">{title}</span>
              <Pill className={colour}>{word}</Pill>
            </p>
            <p className={cn("shrink-0 text-base font-semibold tabular-nums", invoice.status === "void" && "text-muted-foreground line-through")}>{nu(invoice.total)}</p>
          </div>
          {invoice.kind !== "correction" && <p className="mt-1">{daysText(invoice.covers_from, invoice.covers_to)}</p>}
          <p className="mt-0.5 break-words text-muted-foreground">
            <Link href={`/invoice/${invoice.id}`} className="font-medium text-primary-ink underline-offset-4 hover:underline">
              {invoice.number}
            </Link>
            {`, issued ${dayText(invoice.issued_on)}`}
            {unpaid && <span className={cn(overdue && "font-medium text-status-late-ink")}>{`, due ${dayText(invoice.due_on)}`}</span>}
          </p>
        </div>

        {payment && (
          <Note icon={CircleCheck} iconClass="text-status-ready-dot">
            {paymentText(payment)}
          </Note>
        )}
        {invoice.void_reason && <Note icon={FileX2}>Cancelled: {invoice.void_reason}</Note>}
        {invoice.takenBack.map((p) => (
          <Note key={p.id} icon={Undo2}>
            Payment of {dayText(p.paidOn)} taken back: {p.reversalReason}
          </Note>
        ))}
        {quote && !quote.ok && (
          <p className="flex gap-2 break-words rounded-lg bg-status-pay-soft px-3 py-2.5 text-status-pay-ink">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0">
              {quote.problem}. {quote.replacement ? "It has to be replaced before a payment is recorded." : "Cancel this invoice."}
            </span>
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {canManage && quote?.ok && (
            <Button size="sm" onClick={() => open({ what: "pay", invoice })}>
              Record payment
            </Button>
          )}
          {canManage && quote && !quote.ok && quote.replacement && (
            <Button size="sm" onClick={() => open({ what: "replace", invoice })}>
              Replace
            </Button>
          )}
          <Button asChild size="sm" variant="outline">
            <Link href={`/invoice/${invoice.id}`}>
              View invoice<span className="sr-only"> {invoice.number}</span>
            </Link>
          </Button>
          {canManage && unpaid && (
            <Button size="sm" variant="ghost" onClick={() => open({ what: "cancel", invoice })} className="text-muted-foreground">
              Cancel invoice
            </Button>
          )}
          {canManage && payment && (
            <Button size="sm" variant="ghost" onClick={() => open({ what: "takeBack", invoice, payment })} className="text-muted-foreground">
              Take back payment
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}

function Note({ icon: Icon, iconClass, children }: { icon: LucideIcon; iconClass?: string; children: ReactNode }) {
  return (
    <p className="flex gap-2 text-muted-foreground">
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", iconClass)} />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

function paymentText(payment: PaymentView): string {
  const how = payment.journalNumber ? `${payment.method}, journal ${payment.journalNumber}` : payment.method;
  return [`Paid on ${dayText(payment.paidOn)} by ${how}.`, payment.note, payment.recordedBy && `Recorded by ${payment.recordedBy}.`].filter(Boolean).join(" ");
}

function NoInvoices({ summary: { paidUntil, state } }: { summary: Billing["summary"] }) {
  const when =
    paidUntil === null ? "Once an end date is set, the renewal invoice can be issued."
    : state === "trial" || state === "active" ? "Issue the renewal invoice when the paid days are nearly over."
    : "Issue the renewal invoice above.";
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      <span aria-hidden className="grid size-12 place-items-center rounded-2xl bg-copper-50 text-primary-ink">
        <FileClock className="size-5" />
      </span>
      <p className="mt-3 font-medium">No invoices yet</p>
      <p className="mt-1 max-w-sm text-balance text-sm text-muted-foreground">
        {when} It appears here, with its payment.
      </p>
    </div>
  );
}

// --- changes of the end date ---------------------------------------------------------------------------------------------

function EndDateItem({ change, canManage, open }: { change: EndDateChangeView; canManage: boolean; open: OpenDialog }) {
  const takenBack = change.reversalReason !== null;
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 px-4 py-4 text-sm sm:px-5">
      <div className="min-w-0 flex-1 basis-60">
        <p className={cn("font-medium", takenBack && "text-muted-foreground line-through")}>{endDateChangeText(change)}</p>
        <p className="break-words">{change.reason}</p>
        <p className="mt-0.5 break-words text-muted-foreground">
          {dayText(change.changedOn)}
          {change.changedBy && `, by ${change.changedBy}`}
        </p>
        {takenBack && <p className="mt-0.5 break-words text-muted-foreground">Taken back: {change.reversalReason}</p>}
      </div>
      {canManage && !takenBack && (
        <Button variant="ghost" size="sm" onClick={() => open({ what: "takeBackEnd", change })} className="text-muted-foreground max-sm:-ml-3">
          Take back
        </Button>
      )}
    </li>
  );
}

function endDateChangeText({ days, previousPaidUntil }: EndDateChangeView): string {
  const to = dayText(addDays(previousPaidUntil, days));
  // From "no end date" the number of days says nothing.
  if (Math.abs(days) > 3650) return `End date set to ${to}`;
  return `${dayText(previousPaidUntil)} to ${to} (${days > 0 ? "+" : ""}${days} ${Math.abs(days) === 1 ? "day" : "days"})`;
}

function Section({ title, className, children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-base font-semibold">{title}</h2>
      <div className={cn("overflow-hidden rounded-2xl border bg-card shadow-sm", className)}>{children}</div>
    </section>
  );
}
