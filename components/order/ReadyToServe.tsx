"use client";

import { useEffect, useMemo, useState } from "react";
import { BellRing, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { TableWithOrder } from "@/lib/types/order";
import { serveReadyDishes } from "./serveReady";
import { waited } from "@/lib/utils/waited";

// How many tables show before "Show all": enough to work through, short enough that the kitchen and payment lists
// below it stay on the screen.
const FIRST = 6;

// The dishes waiting to be carried out, by table, the longest wait first. It is read straight from the tables, so
// it is always true: a dish leaves the list the moment it is served, with nothing to dismiss. Each row names the
// dishes and has its own Serve button, so a waiter can clear the list without opening a single table.
export default function ReadyToServe({
  tables,
  onOpenTable,
}: {
  tables: TableWithOrder[];
  onOpenTable: (tableId: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [serving, setServing] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(clock);
  }, []);

  const rows = useMemo(() => {
    const list: Array<{
      table: TableWithOrder;
      dishes: string;
      count: number;
      since: number;
      cooking: number;
    }> = [];
    for (const table of tables) {
      const order = table.active_order;
      if (!order) continue;
      const ready = order.items.filter((i) => i.status === "ready");
      if (ready.length === 0) continue;
      const since = Math.min(
        ...ready.map((i) => (i.ready_at ? Date.parse(i.ready_at) : Date.parse(order.updated_at))),
      );
      list.push({
        table,
        count: ready.reduce((n, i) => n + i.quantity, 0),
        dishes: ready.map((i) => `${i.quantity} × ${i.item_name}`).join(", "),
        cooking: order.items
          .filter((i) => i.status === "pending" || i.status === "preparing")
          .reduce((n, i) => n + i.quantity, 0),
        since: Number.isFinite(since) ? since : Date.now(),
      });
    }
    return list.sort((a, b) => a.since - b.since);
  }, [tables]);

  if (rows.length === 0) return null;

  const total = rows.reduce((n, r) => n + r.count, 0);
  const shown = showAll ? rows : rows.slice(0, FIRST);

  const serve = async (orderId: string) => {
    setServing(orderId);
    await serveReadyDishes(orderId);
    setServing(null);
  };

  return (
    <section aria-label="Ready to serve" className="max-w-3xl rounded-2xl border border-status-ready-dot/25 bg-status-ready-soft/50">
      <h2 className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-4 pb-1.5 pt-3.5 text-sm font-semibold">
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-status-ready-strong text-white">
          <BellRing className="size-3.5" aria-hidden="true" />
        </span>
        Ready to serve
        <span className="text-xs font-normal tabular-nums text-muted-foreground">
          {rows.length} {rows.length === 1 ? "table" : "tables"}, {total} {total === 1 ? "dish" : "dishes"}
        </span>
        <span className="hidden text-xs font-normal text-muted-foreground sm:inline">· longest wait first</span>
      </h2>
      <ul className="px-2">
        {shown.map(({ table, dishes, count, since, cooking }) => {
          const orderId = table.active_order!.id;
          return (
            <li key={table.id} className="flex items-center gap-3 border-b border-status-ready-dot/20 px-2 py-2 last:border-b-0">
              <button
                type="button"
                onClick={() => onOpenTable(table.id)}
                aria-label={`Open table ${table.table_number}`}
                aria-haspopup="dialog"
                className="min-w-0 flex-1 rounded-md py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex items-baseline gap-2">
                  <span className="font-semibold">Table {table.table_number}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{waited(since, now)}</span>
                </span>
                <span className="mt-0.5 line-clamp-2 block text-sm text-foreground/80">
                  {dishes}
                  {cooking > 0 && <span className="text-xs text-muted-foreground"> · {cooking} more cooking</span>}
                </span>
              </button>
              <Button
                variant="outline"
                className="min-w-[5.5rem] shrink-0 border-status-ready-dot/50 bg-background px-4 text-status-ready-ink shadow-none hover:border-status-ready-strong hover:bg-status-ready-strong hover:text-white"
                disabled={serving === orderId}
                onClick={() => serve(orderId)}
                aria-label={`Serve ${count} ${count === 1 ? "dish" : "dishes"} at table ${table.table_number}`}
              >
                {serving === orderId ? <Loader2 className="h-4 w-4 animate-spin" /> : `Serve ${count}`}
              </Button>
            </li>
          );
        })}
      </ul>
      {rows.length > FIRST ? (
        <div className="px-4 pb-3 pt-1">
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            aria-expanded={showAll}
            className="min-h-9 rounded-md text-sm font-medium text-status-ready-ink underline-offset-4 hover:underline"
          >
            {showAll ? "Show fewer" : `Show all ${rows.length} tables`}
          </button>
        </div>
      ) : (
        <div className="h-2" />
      )}
    </section>
  );
}
