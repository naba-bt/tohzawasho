"use client";

import { motion } from "framer-motion";
import { useState } from "react";
import { Button } from "@/components/ui/shadcn-button";
import { cn } from "@/lib/utils";
import type { DateRange, TimePeriod } from "./types";

const OPTIONS: { value: TimePeriod; label: string }[] = [
  { value: "daily", label: "Today" },
  { value: "weekly", label: "Week" },
  { value: "monthly", label: "Month" },
  { value: "yearly", label: "Year" },
  { value: "custom", label: "Custom" },
];

// One segmented control. It scrolls sideways when the screen is narrower than its five buttons, and every
// button is at least 44px tall on a phone.
export function PeriodControl({
  value,
  onChange,
}: {
  value: TimePeriod;
  onChange: (value: TimePeriod) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Time period"
      className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden"
    >
      {/* White with a border, like the Orders tabs: a grey track would vanish into the warm page. */}
      <div className="inline-flex min-w-full gap-1 rounded-lg border bg-background p-1 shadow-sm sm:min-w-0">
        {OPTIONS.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={(e) => {
                onChange(option.value);
                // On a narrow screen the chosen segment may be partly off screen.
                e.currentTarget.scrollIntoView({ inline: "nearest", block: "nearest" });
              }}
              className={cn(
                "relative min-h-11 flex-1 whitespace-nowrap rounded-md px-4 text-sm font-medium transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 md:min-h-9 sm:flex-none sm:px-5 coarse:min-h-11",
                active ? "text-white" : "text-foreground hover:bg-background/70",
              )}
            >
              {/* One copper pill that slides to the chosen period, rather than jumping. */}
              {active && (
                <motion.span
                  layoutId="dashboard-period-pill"
                  aria-hidden="true"
                  className="absolute inset-0 rounded-md bg-primary-strong shadow-sm"
                  transition={{ type: "spring", bounce: 0, duration: 0.45 }}
                />
              )}
              <span className="relative">{option.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// Start and end date inputs for the Custom period. Native date pickers are kept because they are the best
// control on a phone; the chosen range is written out as "24 Nov 2026" in the summary line once applied.
export function CustomRangePanel({
  initial,
  onApply,
  onCancel,
}: {
  initial: DateRange | null;
  onApply: (range: DateRange) => void;
  onCancel: () => void;
}) {
  const [start, setStart] = useState(initial?.start ?? "");
  const [end, setEnd] = useState(initial?.end ?? "");
  const invalid = Boolean(start && end && end < start);
  const inputClass =
    "h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:w-44 md:h-9 coarse:h-11";

  return (
    <form
      className="rounded-lg border bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (start && end && !invalid) onApply({ start, end });
      }}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="dashboard-range-start" className="text-sm font-medium">
            Start date
          </label>
          <input
            id="dashboard-range-start"
            type="date"
            value={start}
            max={end || undefined}
            onChange={(e) => setStart(e.target.value)}
            className={inputClass}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="dashboard-range-end" className="text-sm font-medium">
            End date
          </label>
          <input
            id="dashboard-range-end"
            type="date"
            value={end}
            min={start || undefined}
            onChange={(e) => setEnd(e.target.value)}
            className={inputClass}
          />
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={!start || !end || invalid} className="h-11 flex-1 sm:flex-none md:h-9 coarse:h-11">
            Apply dates
          </Button>
          <Button type="button" variant="outline" onClick={onCancel} className="h-11 md:h-9 coarse:h-11">
            Cancel
          </Button>
        </div>
      </div>
      {invalid && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          The end date must be on or after the start date.
        </p>
      )}
    </form>
  );
}
