"use client";

import { motion } from "framer-motion";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { chartLabel, chartLabelLong, formatCurrency } from "./format";
import { EASE_OUT, EASE_RISE } from "./motion";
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

// The gap between bars, matching gap-px / sm:gap-1 on the grid.
const gapFor = (width: number) => (width >= 640 ? 4 : 1);

export function RevenueChart({ points, period }: { points: Point[]; period: TimePeriod }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // The bars' height: it follows the card from 1280px (it fills the height Best sellers gives the row, up to a cap), so the label
  // is placed again when it changes.
  const [areaHeight, setAreaHeight] = useState(0);
  // The bar the pointer or keyboard is on; with none, the label rests on the best bar.
  const [sel, setSel] = useState<number | null>(null);
  const [pos, setPos] = useState({ x: 0, y: 0, stem: 0 });
  // The label waits until the bars have grown in.
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    const area = areaRef.current;
    const heightWatch = area ? new ResizeObserver(([entry]) => setAreaHeight(entry.contentRect.height)) : null;
    if (area) heightWatch?.observe(area);
    const timer = setTimeout(() => setReady(true), 1000);
    return () => {
      observer.disconnect();
      heightWatch?.disconnect();
      clearTimeout(timer);
    };
  }, []);

  const bars = visiblePoints(points, period);
  const count = bars.length;
  const max = Math.max(...bars.map((b) => b.revenue), 1);
  const peak = bars.reduce((best, b, i) => (b.revenue > bars[best].revenue ? i : best), 0);
  const shown = sel !== null && sel < count ? sel : peak;
  const bar = bars[shown];

  // Show every Nth label so the labels never touch, whatever the width.
  const labelsThatFit = Math.max(2, Math.floor((width || 300) / LABEL_WIDTH[period]));
  const step = Math.max(1, Math.ceil(count / labelsThatFit));

  const columns = { gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` };
  // Each bar grows in after the one before; a long period (30 days) still finishes in about a second.
  const stagger = Math.min(0.06, 0.9 / Math.max(count, 1));

  // Where the label sits: centred over its bar, kept inside the chart, just above the top of the bar. Worked out
  // from the data, not from the bar on screen, so it lands where the bar ends up while the bar is still moving.
  useLayoutEffect(() => {
    const area = areaRef.current;
    const tip = tipRef.current;
    if (!area || !tip || !bar) return;
    const w = area.clientWidth;
    const h = area.clientHeight;
    const gap = gapFor(w);
    const col = (w - (count - 1) * gap) / count;
    const centre = shown * (col + gap) + col / 2;
    const x = Math.min(Math.max(centre - tip.offsetWidth / 2, 0), Math.max(w - tip.offsetWidth, 0));
    const top = h * (1 - (bar.revenue > 0 ? bar.revenue / max : 0));
    setPos({ x, y: top - tip.offsetHeight - 10, stem: centre - x });
  }, [shown, width, areaHeight, count, max, bar]);

  const long = bar ? chartLabelLong(bar.date, period) : "";
  const summary = (b: Point) =>
    b.orders > 0 ? `${formatCurrency(b.revenue)}, ${b.orders} order${b.orders === 1 ? "" : "s"}` : "No sales";

  return (
    <div
      ref={wrapRef}
      role="group"
      aria-label={revenueChartTitle(period)}
      className="w-full xl:flex xl:flex-1 xl:flex-col"
      onPointerLeave={() => setSel(null)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setSel(null);
      }}
    >
      <div ref={areaRef} className="relative mt-16 h-48 border-b border-border xl:h-auto xl:min-h-48 xl:max-h-72 xl:flex-1">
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
          {bars.map((b, i) => {
            const height = (b.revenue / max) * 100;
            const on = i === shown;
            return (
              <button
                key={b.date}
                type="button"
                aria-label={`${chartLabelLong(b.date, period)}: ${summary(b)}`}
                onPointerEnter={() => setSel(i)}
                onFocus={() => setSel(i)}
                onClick={() => setSel(i)}
                className="relative flex h-full w-full items-end justify-center rounded-t-sm [-webkit-tap-highlight-color:transparent] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {/* Grows up from the axis when the page opens; a new height (another period, a live payment)
                    slides to it. */}
                <motion.span
                  initial={{ scaleY: 0 }}
                  animate={{ scaleY: 1 }}
                  transition={{ duration: 0.9, ease: EASE_RISE, delay: 0.35 + i * stagger }}
                  className={cn(
                    "block w-full max-w-10 origin-bottom rounded-t-md transition-[height,background-color] duration-500",
                    b.revenue > 0 ? (on ? "bg-primary-strong" : "bg-primary hover:bg-primary-strong") : "bg-border",
                  )}
                  style={{ height: b.revenue > 0 ? `max(${height}%, 2px)` : "2px" }}
                />
              </button>
            );
          })}
        </div>

        {/* One label that glides from bar to bar, with a short stem down to the bar it describes. The bars carry
            the same words for a screen reader, so this one is hidden from it. */}
        {bar && (
          <motion.div
            ref={tipRef}
            aria-hidden="true"
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ x: pos.x, y: pos.y, opacity: ready ? 1 : 0, scale: ready ? 1 : 0.85 }}
            transition={{
              x: { duration: 0.45, ease: EASE_OUT },
              y: { duration: 0.45, ease: EASE_OUT },
              opacity: { duration: 0.3 },
              scale: { type: "spring", bounce: 0, duration: 0.45 },
            }}
            className="pointer-events-none absolute left-0 top-0 z-20 w-max max-w-[11rem] rounded-lg border bg-popover px-3 py-2 text-left text-xs text-popover-foreground shadow-md"
          >
            <span className="block font-medium">{long}</span>
            <span className="block tabular-nums">{summary(bar)}</span>
            {/* Under the bar's centre, even when the label is pushed in from the edge of the chart. */}
            <motion.span
              className="absolute top-full h-2.5 w-px -translate-x-1/2 bg-muted-foreground/50"
              animate={{ left: pos.stem }}
              transition={{ duration: 0.45, ease: EASE_OUT }}
            />
          </motion.div>
        )}
      </div>

      {/* X-axis labels: same columns as the bars, every Nth one shown */}
      <div className="mt-1 grid gap-px sm:gap-1" style={columns} aria-hidden="true">
        {bars.map((b, i) => (
          <div key={b.date} className="relative h-6">
            {i % step === 0 && (
              <span
                className={cn(
                  "absolute left-1/2 top-0 -translate-x-1/2 whitespace-nowrap text-xs transition-colors",
                  i === shown ? "font-semibold text-foreground" : "text-muted-foreground",
                )}
              >
                {chartLabel(b.date, period)}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
