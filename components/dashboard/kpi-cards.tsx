"use client";

import { Banknote, Clock, Receipt, ShoppingCart } from "lucide-react";
import { motion } from "framer-motion";
import type { ReactNode } from "react";
import { CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { formatCurrency, formatHour12, formatWholeNumber } from "./format";
import { MotionCard, fadeUp } from "./motion";
import { RollingNumber } from "./rolling-number";
import type { LoadedAnalytics } from "./types";
import type { OpenDay } from "@/lib/day/service";

function Kpi({
  label,
  icon,
  children,
  caption,
  extra,
  hero = false,
  wide = false,
}: {
  label: string;
  icon: ReactNode;
  children: ReactNode;
  caption: string;
  /** Smaller figures under the main number, inside the same card. */
  extra?: ReactNode;
  /** The one number that matters most: a copper card, so the eye lands on it first. */
  hero?: boolean;
  /** Below 1024px, where the cards sit two to a row, this one takes the whole row. */
  wide?: boolean;
}) {
  return (
    <MotionCard
      lift
      className={cn(
        "relative flex min-h-[8.5rem] flex-col overflow-hidden rounded-2xl sm:min-h-[9.5rem]",
        wide && "max-lg:col-span-2",
        hero && "border-transparent bg-gradient-to-br from-copper-800 to-copper-950 text-white shadow-[0_14px_30px_-16px_rgb(70_41_15/0.7)]",
      )}
    >
      {/* A soft light in the corner of the copper card, like light on metal. */}
      {hero && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(90%_80%_at_100%_100%,rgb(199_136_83/0.35),transparent_60%)]"
        />
      )}
      <CardContent className="relative flex flex-1 flex-col p-4 sm:p-5">
        <div className="flex items-start justify-between gap-2">
          <p className={cn("text-sm font-medium", hero ? "text-white/85" : "text-muted-foreground")}>{label}</p>
          <span
            aria-hidden="true"
            className={cn(
              "grid size-8 shrink-0 place-items-center rounded-full sm:size-9",
              hero ? "bg-white/15 text-white" : "bg-copper-50 text-primary-ink",
            )}
          >
            {icon}
          </span>
        </div>
        {/* Big, but a year's revenue ("Nu. 12,20,920.50") still fits on one line: from 1024px, where four cards
            share the row, it grows with the screen. */}
        <p
          className={cn(
            "mt-auto break-words pt-3 font-heading text-xl font-semibold tabular-nums tracking-tight sm:text-2xl lg:whitespace-nowrap lg:text-[clamp(1.25rem,1.6vw,1.75rem)]",
            // With the whole row to itself, the copper card's number can be really big.
            // (Written as the base and sm sizes, which the lg size then replaces from 1024px.)
            hero && "text-[2rem] leading-tight sm:text-[2rem]",
          )}
        >
          {children}
        </p>
        {extra}
        <p className={cn("mt-1 truncate text-xs", hero ? "text-white/75" : "text-muted-foreground")}>{caption}</p>
      </CardContent>
    </MotionCard>
  );
}

// The four numbers an owner checks first: how much came in, how many orders, what a bill averages, and when
// it was busiest. The previous period's figures are not part of the analytics response, so no comparison is
// shown. GST and service charge sit in their own quieter row, because they are collected for the tax office
// and staff, not earned.
export function KpiCards({
  data,
  periodLabel,
  openDay = null,
}: {
  data: LoadedAnalytics;
  periodLabel: string;
  /** When the business day is on and "Today" is chosen, the card shows the open day (since the last close) instead of the calendar day. */
  openDay?: OpenDay | null;
}) {
  const revenue = openDay ? openDay.revenue : (data.revenue.current_period_revenue ?? 0);
  const orders = openDay ? openDay.orders : (data.revenue.current_period_orders ?? 0);
  const average = orders > 0 ? revenue / orders : 0;
  const gst = openDay ? openDay.gst : (data.revenue.current_period_gst ?? 0);
  const service = openDay ? openDay.service : (data.revenue.current_period_service_charge ?? 0);
  const cash = openDay ? openDay.cash : (data.revenue.current_period_cash ?? 0);
  const bank = openDay ? openDay.bank : (data.revenue.current_period_bank ?? 0);

  const busiest = [...data.peakHours]
    .filter((h) => h.order_count > 0)
    .sort((a, b) => b.order_count - a.order_count || a.hour - b.hour)[0];

  return (
    <section aria-label="Key numbers" className="space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {/* Below 1024px Revenue has the whole first row (a year's total stays on one line on a phone), and
            Busiest hour the last, so the two cards between share a row and no gap is left. */}
        <Kpi
          hero
          wide
          label="Revenue"
          icon={<Banknote className="h-4 w-4" />}
          caption={openDay ? "Open day" : periodLabel}
          extra={
            <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 border-t border-white/20 pt-2 text-sm text-white/85">
              <div className="flex items-baseline gap-1.5">
                <dt>Cash</dt>
                <dd className="font-semibold tabular-nums text-white">
                  <RollingNumber countUp value={cash} formatter={formatCurrency} />
                </dd>
              </div>
              <div className="flex items-baseline gap-1.5">
                <dt>Bank app</dt>
                <dd className="font-semibold tabular-nums text-white">
                  <RollingNumber countUp value={bank} formatter={formatCurrency} />
                </dd>
              </div>
            </dl>
          }
        >
          <RollingNumber countUp value={revenue} formatter={formatCurrency} />
        </Kpi>
        <Kpi label="Orders" icon={<ShoppingCart className="h-4 w-4" />} caption={periodLabel}>
          <RollingNumber countUp value={orders} formatter={formatWholeNumber} />
        </Kpi>
        <Kpi label="Average bill" icon={<Receipt className="h-4 w-4" />} caption="Revenue per order">
          <RollingNumber countUp value={average} formatter={formatCurrency} />
        </Kpi>
        <Kpi
          wide
          label="Busiest hour"
          icon={<Clock className="h-4 w-4" />}
          caption={busiest ? `${busiest.order_count} order${busiest.order_count === 1 ? "" : "s"}` : "No orders yet"}
        >
          {busiest ? formatHour12(busiest.hour) : "None yet"}
        </Kpi>
      </div>

      <motion.div variants={fadeUp} className="flex flex-wrap items-baseline gap-x-6 gap-y-1 px-1 text-sm text-muted-foreground">
        <p className="font-medium">Collected for tax</p>
        <p>
          GST{" "}
          <span className="font-medium text-foreground">
            <RollingNumber countUp value={gst} formatter={formatCurrency} />
          </span>
        </p>
        <p>
          Service charge{" "}
          <span className="font-medium text-foreground">
            <RollingNumber countUp value={service} formatter={formatCurrency} />
          </span>
        </p>
      </motion.div>
    </section>
  );
}
