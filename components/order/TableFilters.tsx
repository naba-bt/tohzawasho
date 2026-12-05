"use client";

import { TableWithOrder } from "@/lib/types/order";
import { statusCounts } from "@/lib/utils/table-status";
import { billsOf } from "@/lib/utils/table-bills";
import { cn } from "@/lib/utils";

export type TableFilter =
  "all" | "serve" | "kitchen" | "pay" | "empty" | "takeaway";

const LABELS: Record<TableFilter, string> = {
  all: "All",
  serve: "To serve",
  kitchen: "Preparing",
  pay: "Ready to pay",
  empty: "Empty",
  takeaway: "Takeaway",
};

/** Whether one bill needs this kind of attention. */
export function billMatches(items: Parameters<typeof statusCounts>[0], filter: TableFilter): boolean {
  const c = statusCounts(items);
  if (filter === "serve") return c.ready > 0;
  // Anything not started or being made, for the kitchen or the bar. A table with one dish ready and another still to
  // make is in To serve and here too: the second dish must not vanish from view because the first is done.
  if (filter === "kitchen") return c.pending + c.preparing > 0;
  // Everything served, or an open bill with no dishes left on it: both wait for the bill to be settled, and both sit in
  // the Ready to pay group on the page, so the tab counts them the same way.
  if (filter === "pay") return c.ready + c.pending + c.preparing === 0;
  return false;
}

// A table with several groups has a bill each (billsOf): it matches when any of its bills does, so a second group's
// ready dishes or unpaid bill is never hidden behind the first's.
export function matchesFilter(
  table: TableWithOrder,
  filter: TableFilter,
): boolean {
  if (filter === "all") return true;
  if (filter === "takeaway") return false; // takeaway orders are not tables: they have their own list
  const bills = billsOf(table);
  if (bills.length === 0) return filter === "empty";
  if (filter === "empty") return false;
  return bills.some((bill) => billMatches(bill.items, filter));
}

// Narrow the tables to the ones that need one kind of attention, with how many each has.
export default function TableFilters({
  tables,
  takeawayCount,
  unseen,
  value,
  onChange,
}: {
  tables: TableWithOrder[];
  /** Tabs with something new that has not been looked at: they get a red dot. */
  unseen?: ReadonlySet<TableFilter>;
  /** How many takeaway orders there are; the Takeaway tab shows only when this is given. */
  takeawayCount?: number;
  value: TableFilter;
  onChange: (next: TableFilter) => void;
}) {
  const keys = (Object.keys(LABELS) as TableFilter[]).filter((key) => key !== "takeaway" || takeawayCount !== undefined);
  // Never scrolls sideways. From 1024px the tabs are one row. Narrower, the six tabs are an even grid (two a row on a
  // phone, three on a tablet) rather than rows that wrap raggedly with one tab left alone on the last; any other number
  // of tabs simply wraps.
  return (
    <div
      role="group"
      aria-label="Show tables"
      className={cn(
        // White, like the cards: the old light grey track was the same shade as the warm page and disappeared.
        "gap-1 rounded-lg border bg-background p-1 shadow-sm md:gap-0.5 md:p-0.5",
        keys.length === 6 ? "grid grid-cols-2 sm:grid-cols-3 lg:flex lg:flex-wrap lg:items-center" : "flex flex-wrap items-center",
      )}
    >
      {keys.map((key) => {
          const count =
            key === "takeaway"
              ? (takeawayCount ?? 0)
              : tables.filter((t) => matchesFilter(t, key)).length;
          const active = value === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => onChange(key)}
              aria-pressed={active}
              className={cn(
                // Each tab takes an equal share of the row, so the bar spans the page instead of leaving it blank.
                // 44px tall on a phone, with room between tabs for a thumb; 32px from md, where a pointer is used.
                "relative flex h-11 flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-8 xl:gap-1 xl:px-1.5 2xl:gap-1.5 2xl:px-2.5 coarse:h-11",
                // The open tab is filled with the brand copper (as the pressed Guest ordering button is), so it reads at a glance.
                active
                  ? "bg-primary-strong font-semibold text-white shadow-sm"
                  : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
              )}
            >
              {LABELS[key]}
              <span
                className={cn(
                  "min-w-5 rounded-full px-1.5 text-center text-xs font-semibold tabular-nums",
                  // On the copper tab the count stays quiet: white on a slightly darker copper, so it reads without
                  // standing out more than the label.
                  active
                    ? "bg-black/15 text-white"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {count}
              </span>
              {/* Something new in this tab that has not been looked at. Red is the one colour no status uses. */}
              {unseen?.has(key) && !active && (
                <>
                  <span
                    className="absolute right-1.5 top-1 size-2.5 rounded-full bg-destructive ring-2 ring-background"
                    aria-hidden="true"
                  />
                  <span className="sr-only">, something new</span>
                </>
              )}
            </button>
          );
        })}
    </div>
  );
}
