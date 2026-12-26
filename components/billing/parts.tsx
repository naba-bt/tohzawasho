// components/billing/parts.tsx
// What the platform's page of one restaurant (RestaurantBilling) and the restaurant's own Billing page (MyBilling) both show: the plan, its
// dates and how an invoice is named, so the two never say or colour the same thing differently.
import type { ReactNode } from "react";
import { FileCheck2, FileClock, FileX2, type LucideIcon } from "lucide-react";
import { QUIET_PILL } from "@/components/billing/StatePill";
import type { BillingSummary, InvoiceView } from "@/lib/plans/billing-read";
import { daysCovered, type Day } from "@/lib/plans/days";
import { PLAN_PRICES } from "@/lib/plans/prices";
import { dueSoonFrom } from "@/lib/plans/state";
import { choiceText, dayText, KIND_NAMES, nu, PLAN_NAMES } from "@/lib/plans/words";
import { cn } from "@/lib/utils";

export function Section({ title, className, children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-base font-semibold">{title}</h2>
      <div className={cn("overflow-hidden rounded-2xl border bg-card shadow-sm", className)}>{children}</div>
    </section>
  );
}

/** The plan and its price: copper for Premium. */
export function PlanPanel({ summary }: { summary: BillingSummary }) {
  const premium = summary.plan === "premium";
  return (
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
  );
}

/** The three days that matter, on a line that fills up as they pass. The last day of access is left out when it is null. */
export function Milestones({ today, trial, paidUntil, lastDayOfAccess }: { today: Day; trial: boolean; paidUntil: Day; lastDayOfAccess: Day | null }) {
  const steps = [
    { label: "Time to renew", day: dueSoonFrom({ paid_until: paidUntil }) },
    { label: trial ? "Trial ends" : "Paid until", day: paidUntil },
    ...(lastDayOfAccess !== null && lastDayOfAccess > paidUntil ? [{ label: "Last day of access", day: lastDayOfAccess }] : []),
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

export const INVOICE_STATUS: Record<InvoiceView["status"], { word: string; colour: string; icon: LucideIcon }> = {
  unpaid: { word: "Unpaid", colour: "bg-status-pay-soft text-status-pay-ink", icon: FileClock },
  paid: { word: "Paid", colour: "bg-status-ready-soft text-status-ready-ink", icon: FileCheck2 },
  void: { word: "Cancelled", colour: QUIET_PILL, icon: FileX2 },
};

export const invoiceTitle = (invoice: Pick<InvoiceView, "kind" | "plan" | "period" | "description">): string =>
  invoice.kind === "correction" ? (invoice.description ?? KIND_NAMES.correction) : `${KIND_NAMES[invoice.kind]}: ${choiceText(invoice)}`;
