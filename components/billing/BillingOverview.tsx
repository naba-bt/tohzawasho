"use client";
// components/billing/BillingOverview.tsx
// Every restaurant's subscription (docs/plans/subscription-plans.md, 8.2): the money of this month, how many restaurants are in
// each state (also the filter), and the list, the soonest end date first.
import { useState } from "react";
import Link from "next/link";
import { Banknote, ChevronRight, Search } from "lucide-react";
import { Pill, QUIET_PILL, RestaurantMark, STATE_DOTS, StatePill } from "@/components/billing/StatePill";
import { timeLeft } from "@/components/billing/standing";
import { SegmentedControl } from "@/components/dashboard/segmented-control";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/shadcn-button";
import type { BillingOverview as Overview, BillingRow } from "@/lib/plans/billing-read";
import type { Day } from "@/lib/plans/days";
import type { SubscriptionState } from "@/lib/plans/state";
import type { Plan } from "@/lib/plans/prices";
import { choiceText, dayText, nu, PLAN_NAMES, STATE_NAMES } from "@/lib/plans/words";
import { cn } from "@/lib/utils";

type StateFilter = SubscriptionState | "all";
const STATES = Object.keys(STATE_NAMES) as SubscriptionState[];

/** What a state means, shown above the list while it is chosen. */
const MEANING: Record<StateFilter, string> = {
  all: "The soonest end date first.",
  trial: "In the free trial, nothing paid yet.",
  active: "Paid for, or without an end date yet.",
  due_soon: "The paid days end within 7 days.",
  grace: "The paid days are over, access has not ended yet.",
  expired: "No access until an invoice is paid.",
};

export default function BillingOverview({ overview }: { overview: Overview }) {
  const { counts, rows, notStarted, today } = overview;
  const [search, setSearch] = useState("");
  const [state, setState] = useState<StateFilter>("all");
  const [plan, setPlan] = useState<Plan | "all">("all");

  const wanted = search.trim().toLowerCase();
  const shown = rows.filter(
    (row) => (state === "all" || row.state === state) && (plan === "all" || row.plan === plan) && row.name.toLowerCase().includes(wanted),
  );
  const clear = () => {
    setSearch("");
    setState("all");
    setPlan("all");
  };

  return (
    <>
      <div className="grid gap-3 lg:grid-cols-[19rem_minmax(0,1fr)] lg:gap-4">
        <Money counts={counts} />
        <States counts={counts} state={state} onChange={setState} />
      </div>

      <section aria-label="Restaurants" className="overflow-hidden rounded-2xl border bg-card shadow-sm">
        <div className="flex flex-col gap-3 border-b p-4 lg:flex-row lg:items-center lg:justify-between lg:px-5">
          <div>
            <h2 className="font-semibold">{state === "all" ? "All restaurants" : STATE_NAMES[state]}</h2>
            <p className="text-sm text-muted-foreground">{MEANING[state]}</p>
          </div>
          <div className="flex flex-col gap-2 min-[480px]:flex-row min-[480px]:items-center">
            <div className="relative flex-1 lg:w-56 lg:flex-none">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input aria-label="Search restaurants" placeholder="Search by name" value={search} onChange={(e) => setSearch(e.target.value)} className="h-11 pl-9 md:h-11" />
            </div>
            <SegmentedControl
              label="Plan"
              value={plan}
              onChange={setPlan}
              options={[
                { value: "all", label: "Any plan" },
                { value: "basic", label: PLAN_NAMES.basic },
                { value: "premium", label: PLAN_NAMES.premium },
              ]}
            />
          </div>
        </div>

        {shown.length > 0 ? (
          <>
            <div aria-hidden className={cn("hidden border-b bg-muted/50 px-5 py-2.5 text-xs font-medium text-muted-foreground", COLUMNS)}>
              <span>Restaurant</span>
              <span>Status</span>
              <span>Plan</span>
              <span>Paid until</span>
              <span className="text-right">To pay</span>
            </div>
            <ul className="divide-y">
              {shown.map((row) => (
                <li key={row.businessId}>
                  <RestaurantRow row={row} today={today} />
                </li>
              ))}
            </ul>
          </>
        ) : rows.length === 0 ? (
          <p className="px-4 py-12 text-center text-sm text-muted-foreground">A restaurant appears here once its owner has set it up.</p>
        ) : (
          <div className="flex flex-col items-center gap-3 px-4 py-12 text-center text-sm">
            <p className="text-muted-foreground">No restaurant matches.</p>
            <Button variant="outline" onClick={clear}>
              Show all restaurants
            </Button>
          </div>
        )}

        {notStarted.length > 0 && (
          <p className="border-t bg-muted/40 px-4 py-3 text-sm text-muted-foreground lg:px-5">
            Approved, but not set up yet, so nothing to bill: {notStarted.join(", ")}.
          </p>
        )}
      </section>
    </>
  );
}

/** The copper card, as on a restaurant's own dashboard: the one figure that matters most. */
function Money({ counts }: { counts: Overview["counts"] }) {
  return (
    <section
      aria-label="Money"
      className="relative flex flex-col overflow-hidden rounded-2xl bg-gradient-to-br from-copper-800 to-copper-950 p-5 text-white shadow-[0_14px_30px_-16px_rgb(70_41_15/0.7)]"
    >
      <span aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(90%_80%_at_100%_100%,rgb(199_136_83/0.35),transparent_60%)]" />
      <div className="relative flex items-start justify-between gap-2">
        <p className="text-sm font-medium text-white/85">Collected this month</p>
        <span aria-hidden className="grid size-9 place-items-center rounded-full bg-white/15">
          <Banknote className="size-4" />
        </span>
      </div>
      <p className="relative mt-auto pt-3 font-heading text-3xl font-semibold tabular-nums tracking-tight">{nu(counts.collectedThisMonth)}</p>
      <p className="relative mt-3 border-t border-white/20 pt-3 text-sm text-white/85">
        {counts.openCount === 0 ? (
          "No invoice is waiting for payment"
        ) : (
          <>
            <span className="font-semibold tabular-nums text-white">{nu(counts.openTotal)}</span> to pay on {counts.openCount} {counts.openCount === 1 ? "invoice" : "invoices"}
          </>
        )}
      </p>
    </section>
  );
}

/** How the restaurants are spread over the states. Each figure is a button that shows only those. */
function States({ counts, state, onChange }: { counts: Overview["counts"]; state: StateFilter; onChange: (state: StateFilter) => void }) {
  const total = STATES.reduce((sum, s) => sum + counts.states[s], 0);
  const options: Array<{ value: StateFilter; label: string; count: number }> = [
    { value: "all", label: "All", count: total },
    ...STATES.map((s) => ({ value: s, label: STATE_NAMES[s], count: counts.states[s] })),
  ];
  return (
    <section aria-label="Restaurants by status" className="flex flex-col rounded-2xl border bg-card p-4 shadow-sm sm:p-5">
      <p className="text-sm font-medium text-muted-foreground">Restaurants by status</p>
      <div aria-hidden className="mt-4 flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-muted">
        {STATES.filter((s) => counts.states[s] > 0).map((s) => (
          <span key={s} style={{ flexGrow: counts.states[s] }} className={cn("transition-opacity duration-200", STATE_DOTS[s], state !== "all" && state !== s && "opacity-25")} />
        ))}
      </div>
      <div role="group" aria-label="Show restaurants" className="-mx-1 mt-auto grid grid-cols-3 gap-1 pt-4 xl:grid-cols-6">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={state === option.value}
            onClick={() => onChange(state === option.value ? "all" : option.value)}
            className={cn(
              "rounded-lg px-2.5 py-2 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              state === option.value ? "bg-copper-100" : "hover:bg-muted",
            )}
          >
            <span className={cn("block font-heading text-2xl font-semibold tabular-nums leading-tight", option.count === 0 && "text-muted-foreground/70")}>{option.count}</span>
            <span className="mt-0.5 flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-muted-foreground">
              {option.value !== "all" && <span aria-hidden className={cn("size-2 shrink-0 rounded-full", STATE_DOTS[option.value])} />}
              {option.label}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

// A table row on a computer. On a phone the plan and the dates sit under the name, and the status and the amount on the right.
const COLUMNS = "xl:grid xl:grid-cols-[minmax(0,2.2fr)_6.5rem_minmax(0,1.5fr)_minmax(0,1.4fr)_minmax(0,1.1fr)_1rem] xl:items-center xl:gap-4";
const CELL = "xl:col-auto xl:row-auto xl:pl-0";

function RestaurantRow({ row, today }: { row: BillingRow; today: Day }) {
  const left = timeLeft(row, today);
  return (
    <Link
      href={`/super-admin-dashboard/billing/${row.businessId}`}
      className={cn(
        "group grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 px-4 py-4 text-sm transition-colors hover:bg-copper-50/70 focus-visible:bg-copper-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring xl:px-5 xl:py-3.5",
        COLUMNS,
      )}
    >
      <span className="flex min-w-0 items-center gap-3">
        <RestaurantMark name={row.name} />
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 break-words font-semibold">{row.name}</span>
          {row.suspended && <Pill className={QUIET_PILL}>Suspended</Pill>}
          {row.isTest && <Pill className={QUIET_PILL}>Test, not counted</Pill>}
        </span>
      </span>
      <span className="self-center justify-self-end xl:justify-self-start">
        <StatePill state={row.state} />
      </span>
      <span className={cn("col-start-1 row-start-2 pl-[3.25rem]", CELL)}>
        {choiceText(row)}
        {row.coming && (
          <span className="block text-xs text-muted-foreground">
            {choiceText(row.coming)} from {dayText(row.coming.from)}
          </span>
        )}
      </span>
      <span className={cn("col-start-1 row-start-3 pl-[3.25rem] text-muted-foreground xl:text-foreground", row.openCount === 0 && "col-span-2", CELL)}>
        {row.paidUntil === null ? (
          <span className="text-muted-foreground">No end date</span>
        ) : (
          <>
            <span className="xl:hidden">{row.trial ? "Trial to " : "Until "}</span>
            {dayText(row.paidUntil)}
            <span className={cn("block text-xs text-muted-foreground", row.state === "due_soon" && "text-status-pay-ink", row.state === "grace" && "text-status-late-ink")}>{left}</span>
          </>
        )}
      </span>
      <span className={cn("col-start-2 row-span-2 row-start-2 text-right tabular-nums", CELL, row.openCount === 0 && "hidden text-muted-foreground xl:block")}>
        {row.openCount === 0 ? (
          "Nothing"
        ) : (
          <>
            <span className="block whitespace-nowrap font-semibold">{nu(row.openTotal)}</span>
            {row.openDue && <span className={cn("block text-xs text-muted-foreground", row.openDue < today && "text-status-late-ink")}>due {dayText(row.openDue)}</span>}
          </>
        )}
      </span>
      <ChevronRight className="hidden size-4 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 xl:block" aria-hidden />
    </Link>
  );
}
