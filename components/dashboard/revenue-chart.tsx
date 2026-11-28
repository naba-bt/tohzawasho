"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { chartLabel, chartLabelLong, formatCurrency } from "./format";
import type { TimePeriod } from "./types";

type Point = { date: string; revenue: number; orders: number };

// The server sends every hour from midnight until now. Opening hours are not part of the analytics
// response, so for Today we keep one hour before the first sale up to the current hour; the quiet hours
// before opening are dropped. Other periods show every bucket.
export function visiblePoints(points: Point[], period: TimePeriod): Point[] {
  if (period !== "daily") return points;
  const first = points.findIndex((p) => p.revenue > 0 || p.orders > 0);
  if (first === -1) return [];
  return points.slice(Math.max(0, first - 1));
}

// Approximate width of one x-axis label at 12px, used to decide how many labels fit.
const LABEL_WIDTH: Record<TimePeriod, number> = {
  daily: 44,
  weekly: 56,
  monthly: 58,
  custom: 58,
  yearly: 40,
};

export function revenueChartTitle(period: TimePeriod) {
  if (period === "daily") return "Revenue by hour";
  if (period === "yearly") return "Revenue by month";
  return "Revenue by day";
}

export function RevenueChart({ points, period }: { points: Point[]; period: TimePeriod }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const bars = visiblePoints(points, period);
  const count = bars.length;
  const max = Math.max(...bars.map((b) => b.revenue), 1);

  // Show every Nth label so the labels never touch, whatever the width.
  const labelsThatFit = Math.max(2, Math.floor((width || 300) / LABEL_WIDTH[period]));
  const step = Math.max(1, Math.ceil(count / labelsThatFit));

  const columns = { gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` };

  return (
    <div ref={wrapRef} role="group" aria-label={revenueChartTitle(period)} className="w-full">
      <div className="relative mt-14 h-48 border-b border-border">
        {/* Gridlines with their values */}
        <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-border" />
        <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-border" />
        <span className="pointer-events-none absolute -top-5 left-0 text-xs text-muted-foreground">
          {formatCurrency(max)}
        </span>
        <span className="pointer-events-none absolute left-0 top-1/2 -translate-y-full pb-0.5 text-xs text-muted-foreground">
          {formatCurrency(max / 2)}
        </span>

        <div className="absolute inset-0 grid items-end gap-px sm:gap-1" style={columns}>
          {bars.map((bar, i) => {
            const height = (bar.revenue / max) * 100;
            const align =
              i < count / 4 ? "left-0" : i >= (count * 3) / 4 ? "right-0" : "left-1/2 -translate-x-1/2";
            const long = chartLabelLong(bar.date, period);
            const summary =
              bar.orders > 0
                ? `${formatCurrency(bar.revenue)}, ${bar.orders} order${bar.orders === 1 ? "" : "s"}`
                : "No sales";
            return (
              <button
                key={bar.date}
                type="button"
                aria-label={`${long}: ${summary}`}
                className="group relative flex h-full w-full items-end justify-center rounded-t-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  role="tooltip"
                  className={cn(
                    "pointer-events-none absolute z-20 mb-1.5 w-max max-w-[11rem] rounded-md border bg-popover px-3 py-2 text-left text-xs text-popover-foreground opacity-0 shadow-md transition-opacity duration-150 group-hover:opacity-100 group-focus:opacity-100",
                    align,
                  )}
                  style={{ bottom: `${height}%` }}
                >
                  <span className="block font-medium">{long}</span>
                  <span className="block">{summary}</span>
                </span>
                <span
                  className={cn(
                    "block w-full max-w-10 rounded-t-sm transition-colors duration-150",
                    bar.revenue > 0
                      ? "bg-primary group-hover:bg-primary-strong group-focus:bg-primary-strong"
                      : "bg-border",
                  )}
                  style={{ height: bar.revenue > 0 ? `max(${height}%, 2px)` : "2px" }}
                />
              </button>
            );
          })}
        </div>
      </div>

      {/* X-axis labels: same columns as the bars, every Nth one shown */}
      <div className="mt-1 grid gap-px sm:gap-1" style={columns} aria-hidden="true">
        {bars.map((bar, i) => (
          <div key={bar.date} className="relative h-6">
            {i % step === 0 && (
              <span className="absolute left-1/2 top-0 -translate-x-1/2 whitespace-nowrap text-xs text-muted-foreground">
                {chartLabel(bar.date, period)}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
