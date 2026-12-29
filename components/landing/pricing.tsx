"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";

import { Button } from "@/components/ui/shadcn-button";
import { PLAN_PRICES, PERIODS, type Period, type Plan } from "@/lib/plans/prices";
import { cn } from "@/lib/utils";
import { Ground } from "./grounds";

const nu = (n: number) => `Nu. ${n.toLocaleString("en-US")}`;

const PERIOD_NAMES: Record<Period, string> = { monthly: "Monthly", yearly: "Yearly" };

const BASIC = [
  "Your menu with photos, sizes, prices and vegetarian marks",
  "Hide a dish or mark it sold out in one tap",
  "A QR card for every table, in your own colours",
  "Guests browse, search and filter the menu",
  "Call a waiter, with a bell on your screen",
  "Unlimited dishes, tables and QR cards",
];

const PREMIUM = [
  "Guests order from their own phones",
  "Orders page for the whole restaurant",
  "Kitchen and bar screens",
  "Takeaway orders",
  "Split bills, discounts and receipts",
  "Service charge and GST on the bill",
  "Sales dashboard and payment history",
  "Unlimited staff accounts, each with its own role",
];

/** What the yearly price works out to, from the prices themselves. */
function yearly(plan: Plan) {
  const { monthly, yearly: year } = PLAN_PRICES[plan];
  return { perMonth: Math.round(year / 12), saved: monthly * 12 - year };
}

function Price({ plan, period, className }: { plan: Plan; period: Period; className?: string }) {
  const y = yearly(plan);
  return (
    <div>
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-heading text-[2.75rem] font-medium leading-none tracking-[-0.03em] tabular-nums sm:text-5xl">
          {nu(PLAN_PRICES[plan][period])}
        </span>
        <span className="text-base">{period === "monthly" ? "a month" : "a year"}</span>
      </p>
      <p className={cn("mb-6 mt-3 min-h-[3rem] text-sm leading-6", className)}>
        {period === "monthly"
          ? `Or ${nu(PLAN_PRICES[plan].yearly)} for a whole year.`
          : `About ${nu(y.perMonth)} a month. You save ${nu(y.saved)} on twelve monthly payments.`}
      </p>
    </div>
  );
}

function List({ items, tick }: { items: string[]; tick: string }) {
  return (
    <ul className="space-y-3">
      {items.map((item) => (
        <li key={item} className="flex gap-3 text-balance text-[0.9375rem] leading-6">
          <Check aria-hidden className={cn("mt-1 size-4 shrink-0", tick)} strokeWidth={2.5} />
          {item}
        </li>
      ))}
    </ul>
  );
}

export function Pricing() {
  const [period, setPeriod] = useState<Period>("monthly");
  const name = useId();

  return (
    <section id="pricing" className="relative isolate scroll-mt-16 overflow-hidden pb-16 pt-20 lg:pb-20 lg:pt-28">
      <Ground tone="mist" />
      <div className="mx-auto max-w-[82.5rem] px-5 sm:px-8">
        <div className="flex flex-col gap-8 md:flex-row md:items-end md:justify-between">
          <div>
            <h2 className="max-w-[18ch] text-balance text-[clamp(2rem,1.4rem+2.4vw,3.25rem)] font-medium leading-[1.08] tracking-[-0.03em] text-serve-strong">
              Two plans, one price for the whole restaurant
            </h2>
            <p className="mt-4 max-w-[36rem] text-balance leading-relaxed text-serve">
              No limit on dishes, tables or QR cards in either plan.
            </p>
          </div>

          <fieldset className="shrink-0">
            <legend className="sr-only">Pay monthly or yearly</legend>
            <div className="inline-grid grid-cols-2 rounded-full bg-serve-strong/[0.06] p-1">
              {PERIODS.map((p) => (
                <label key={p} className="cursor-pointer">
                  <input
                    type="radio"
                    name={name}
                    value={p}
                    checked={period === p}
                    onChange={() => setPeriod(p)}
                    className="peer sr-only"
                  />
                  <span className="flex h-11 items-center justify-center rounded-full px-6 text-sm font-medium text-serve transition-colors peer-checked:bg-serve-strong peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2">
                    {PERIOD_NAMES[p]}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <div className="mt-12 grid gap-5 lg:grid-cols-12" aria-live="polite">
          <div className="flex flex-col rounded-[1.75rem] bg-white p-6 text-serve-strong sm:p-8 lg:col-span-5">
            <h3 className="text-2xl font-medium tracking-[-0.02em]">Basic</h3>
            <p className="mb-6 mt-2 text-balance leading-relaxed text-serve">A menu your guests read on their phones.</p>
            <Price plan="basic" period={period} className="text-serve" />
            <List items={BASIC} tick="text-copper-700" />
          </div>

          <div className="flex flex-col relative isolate overflow-hidden rounded-[1.75rem] bg-[#2b1a0f] p-6 text-white sm:p-8 lg:col-span-7">
            <Ground tone="night" />
            {/* The label is less tall than the heading, so the rows of both cards still line up. */}
            <h3 className="flex items-center gap-3 text-2xl font-medium tracking-[-0.02em]">
              Premium{" "}
              <span className="whitespace-nowrap rounded-full bg-copper-200 px-3 py-1 font-sans text-sm font-medium leading-5 tracking-normal text-[#2b1a0f] [word-spacing:0]">
                Best value
              </span>
            </h3>
            <p className="mb-6 mt-2 text-balance leading-relaxed text-copper-100">
              The menu, and everything from the order to the bill.
            </p>
            <Price plan="premium" period={period} className="text-copper-100" />
            <p className="mb-4 font-semibold">Everything in Basic, and</p>
            <div className="sm:[&_ul]:grid sm:[&_ul]:grid-cols-2 sm:[&_ul]:gap-x-8 sm:[&_ul]:gap-y-3 sm:[&_ul]:space-y-0">
              <List items={PREMIUM} tick="text-copper-200" />
            </div>
          </div>
        </div>

        <div className="mt-8 flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between lg:gap-12">
          <p className="max-w-[62ch] text-balance text-[0.9375rem] leading-relaxed text-serve">
            Prices are before GST. You pay by bank transfer, bank app or cash. Subscriptions have not started yet, so
            registering costs nothing today, and you choose a plan later.
          </p>
          <Button asChild className="h-12 shrink-0 rounded-full px-6 text-base md:h-12">
            <Link href="/signup">Register your restaurant</Link>
          </Button>
        </div>
      </div>
    </section>
  );
}
