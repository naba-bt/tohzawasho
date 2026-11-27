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

// The top of the axis: four equal steps, each a round number (1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 times a power of ten), at
// or above the largest bar. So the axis reads 0, 6k, 12k, 18k, 24k and not 0, 5,580.4, 11,160.75.
export function niceCeiling(max: number): number {
  if (max <= 0) return 4;
  const quarter = max / 4;
  const exp = Math.pow(10, Math.floor(Math.log10(quarter)));
  const f = quarter / exp;
  const nice = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => f <= n) ?? 10;
  return nice * exp * 4;
}

const compact = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 });
const axisLabel = (value: number) => (value === 0 ? "0" : compact.format(value));

const BUCKET: Record<TimePeriod, string> = {
  daily: "hour",
  weekly: "day",
  monthly: "day",
  custom: "day",
  yearly: "month",
};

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
  const total = bars.reduce((n, b) => n + b.revenue, 0);
  const average = count > 0 ? total / count : 0;
  const bestIndex = bars.reduce((best, b, i) => (b.revenue > bars[best].revenue ? i : best), 0);
  const best = bars[bestIndex];
  const top = niceCeiling(Math.max(...bars.map((b) => b.revenue), 1));
  const ticks = [1, 0.75, 0.5, 0.25, 0].map((t) => t * top);

  // Show every Nth label so the labels never touch, whatever the width.
  const labelsThatFit = Math.max(2, Math.floor(Math.max(width - 48, 200) / LABEL_WIDTH[period]));
  const step = Math.max(1, Math.ceil(count / labelsThatFit));

  const columns = { gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` };

  return (
    <div
      ref={wrapRef}
      role="group"
      aria-label={revenueChartTitle(period)}
      className="flex h-full min-h-[22rem] w-full flex-col"
    >
      {/* What the bars add up to, before the owner has to read them */}
      <dl className="mb-5 flex flex-wrap gap-x-8 gap-y-3">
        <div>
          <dt className="text-xs text-muted-foreground">Total</dt>
          <dd className="text-xl font-semibold tabular-nums">{formatCurrency(total)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Average per {BUCKET[period]}</dt>
          <dd className="text-xl font-semibold tabular-nums">{formatCurrency(Math.round(average))}</dd>
        </div>
        {best && best.revenue > 0 && (
          <div>
            <dt className="text-xs text-muted-foreground">Best {BUCKET[period]}</dt>
            <dd className="text-xl font-semibold tabular-nums">
              {formatCurrency(best.revenue)}
              <span className="ml-2 text-sm font-normal text-muted-foreground">
                {chartLabelLong(best.date, period)}
              </span>
            </dd>
          </div>
        )}
      </dl>

      <div className="flex min-h-56 flex-1">
        {/* The money scale gets its own gutter, so no label ever sits on a bar */}
        <div className="relative w-11 shrink-0" aria-hidden="true">
          {ticks.map((t, i) => (
            <span
              key={i}
              className="absolute right-2 -translate-y-1/2 text-xs tabular-nums text-muted-foreground"
              style={{ top: `${(i / 4) * 100}%` }}
            >
              {axisLabel(t)}
            </span>
          ))}
        </div>

        <div className="relative flex-1 border-b border-border">
          {ticks.slice(0, 4).map((_, i) => (
            <div
              key={i}
              className="pointer-events-none absolute inset-x-0 border-t border-dashed border-border/70"
              style={{ top: `${(i / 4) * 100}%` }}
            />
          ))}

          {/* The average, so every bar reads as above or below normal */}
          {average > 0 && (
            <div
              className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-dashed border-primary-ink/60"
              style={{ bottom: `${(average / top) * 100}%` }}
            >
              <span className="absolute -top-5 right-0 rounded bg-background/90 px-1 text-xs font-medium text-primary-ink">
                average
              </span>
            </div>
          )}

          <div className="absolute inset-0 grid items-end gap-px sm:gap-1" style={columns}>
            {bars.map((bar, i) => {
              const height = (bar.revenue / top) * 100;
              const align =
                i < count / 4 ? "left-0" : i >= (count * 3) / 4 ? "right-0" : "left-1/2 -translate-x-1/2";
              const long = chartLabelLong(bar.date, period);
              const summary =
                bar.orders > 0
                  ? `${formatCurrency(bar.revenue)}, ${bar.orders} order${bar.orders === 1 ? "" : "s"}`
                  : "No sales";
              const isBest = i === bestIndex && bar.revenue > 0;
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
                      bar.revenue <= 0
                        ? "bg-border"
                        : isBest
                          ? "bg-primary-strong"
                          : bar.revenue >= average
                            ? "bg-primary group-hover:bg-primary-strong group-focus:bg-primary-strong"
                            : "bg-primary/45 group-hover:bg-primary group-focus:bg-primary",
                    )}
                    style={{ height: bar.revenue > 0 ? `max(${height}%, 2px)` : "2px" }}
                  />
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* X-axis labels: same columns as the bars, every Nth one shown */}
      <div className="flex" aria-hidden="true">
        <div className="w-11 shrink-0" />
        <div className="mt-1 grid flex-1 gap-px sm:gap-1" style={columns}>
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
    </div>
  );
}
