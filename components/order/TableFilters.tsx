"use client";

import { TableWithOrder } from "@/lib/types/order";
import { statusCounts } from "@/lib/utils/table-status";
import { billsOf } from "@/lib/utils/table-bills";
import { cn } from "@/lib/utils";

export type TableFilter = "all" | "serve" | "kitchen" | "pay" | "empty";

const LABELS: Record<TableFilter, string> = {
  all: "All",
  serve: "To serve",
  kitchen: "In the kitchen",
  pay: "Ready to pay",
  empty: "Empty",
};

/** Whether one bill needs this kind of attention. */
export function billMatches(items: Parameters<typeof statusCounts>[0], filter: TableFilter): boolean {
  const c = statusCounts(items);
  if (filter === "serve") return c.ready > 0;
  // The same split as the groups on the page: a bill with something ready is in To serve, not here too.
  if (filter === "kitchen") return c.ready === 0 && c.pending + c.preparing > 0;
  if (filter === "pay") return items.length > 0 && c.ready + c.pending + c.preparing === 0;
  return false;
}

// A table with several groups has a bill each (billsOf): it matches when any of its bills does, so a second group's
// ready dishes or unpaid bill is never hidden behind the first's.
export function matchesFilter(table: TableWithOrder, filter: TableFilter): boolean {
  if (filter === "all") return true;
  const bills = billsOf(table);
  if (bills.length === 0) return filter === "empty";
  if (filter === "empty") return false;
  return bills.some((bill) => billMatches(bill.items, filter));
}

// Narrow the tables to the ones that need one kind of attention, with how many each has.
export default function TableFilters({
  tables,
  value,
  onChange,
}: {
  tables: TableWithOrder[];
  value: TableFilter;
  onChange: (next: TableFilter) => void;
}) {
  return (
    <div className="-mx-1 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div
        role="group"
        aria-label="Show tables"
        className="inline-flex h-11 items-center gap-0.5 rounded-lg border bg-muted/50 p-0.5 md:h-9"
      >
        {(Object.keys(LABELS) as TableFilter[]).map((key) => {
          const count = tables.filter((t) => matchesFilter(t, key)).length;
          const active = value === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => onChange(key)}
              aria-pressed={active}
              className={cn(
                "flex h-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {LABELS[key]}
              <span className="text-xs tabular-nums opacity-70">{count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
