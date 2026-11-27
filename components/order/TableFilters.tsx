"use client";

import { TableWithOrder } from "@/lib/types/order";
import { statusCounts } from "@/lib/utils/table-status";
import { cn } from "@/lib/utils";

export type TableFilter = "all" | "serve" | "kitchen" | "pay" | "empty";

const LABELS: Record<TableFilter, string> = {
  all: "All",
  serve: "To serve",
  kitchen: "In the kitchen",
  pay: "Ready to pay",
  empty: "Empty",
};

export function matchesFilter(table: TableWithOrder, filter: TableFilter): boolean {
  const order = table.active_order;
  if (filter === "all") return true;
  if (!order) return filter === "empty";
  const c = statusCounts(order.items);
  if (filter === "serve") return c.ready > 0;
  // The same split as the groups on the page: a table with something ready is in To serve, not here too.
  if (filter === "kitchen") return c.ready === 0 && c.pending + c.preparing > 0;
  if (filter === "pay") return order.items.length > 0 && c.ready + c.pending + c.preparing === 0;
  return false;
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
    <div role="group" aria-label="Show tables" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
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
              "inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors md:min-h-9",
              active ? "border-primary-strong bg-primary-strong text-white" : "bg-background text-muted-foreground hover:text-foreground",
            )}
          >
            {LABELS[key]}
            <span className={cn("tabular-nums text-xs", active ? "text-white/80" : "text-muted-foreground")}>{count}</span>
          </button>
        );
      })}
    </div>
  );
}
