"use client";

import { useEffect, useMemo, useState } from "react";
import { BellRing, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { TableWithOrder } from "@/lib/types/order";
import { serveReadyDishes } from "./serveReady";

// How long ago, in words a waiter reads at a glance.
function waited(since: number, now: number) {
  const mins = Math.max(0, Math.floor((now - since) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)} h ${mins % 60} min`;
}

// The dishes waiting to be carried out, by table, the longest wait first. It is read straight from the tables, so
// it is always true: a dish leaves the list the moment it is served, with nothing to dismiss.
export default function ReadyToServe({
  tables,
  onOpenTable,
}: {
  tables: TableWithOrder[];
  onOpenTable: (tableId: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [serving, setServing] = useState<string | null>(null);
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(clock);
  }, []);

  const rows = useMemo(() => {
    const list: Array<{ table: TableWithOrder; dishes: string; count: number; since: number }> = [];
    for (const table of tables) {
      const order = table.active_order;
      if (!order) continue;
      const ready = order.items.filter((i) => i.status === "ready");
      if (ready.length === 0) continue;
      const since = Math.min(...ready.map((i) => (i.ready_at ? Date.parse(i.ready_at) : Date.parse(order.updated_at))));
      list.push({
        table,
        count: ready.reduce((n, i) => n + i.quantity, 0),
        dishes: ready.map((i) => `${i.quantity} × ${i.item_name}`).join(", "),
        since: Number.isFinite(since) ? since : now,
      });
    }
    return list.sort((a, b) => a.since - b.since);
    // `now` only matters for the fallback; the wait text below reads it at render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tables]);

  const total = rows.reduce((n, r) => n + r.count, 0);

  const serve = async (orderId: string) => {
    setServing(orderId);
    await serveReadyDishes(orderId);
    setServing(null);
  };

  return (
    <section aria-label="Ready to serve" className="rounded-xl border bg-background">
      <header className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <BellRing className="h-4 w-4 text-primary-ink" aria-hidden="true" />
          Ready to serve
        </h2>
        {total > 0 && (
          <span className="rounded-full bg-copper-900 px-2 py-0.5 text-xs font-semibold text-white">{total}</span>
        )}
      </header>
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">Nothing is waiting to be served.</p>
      ) : (
        <ul className="max-h-[60vh] divide-y overflow-y-auto">
          {rows.map(({ table, dishes, count, since }) => (
            <li key={table.id} className="flex items-start justify-between gap-3 px-4 py-3">
              <button
                type="button"
                onClick={() => onOpenTable(table.id)}
                className="min-w-0 flex-1 text-left"
                aria-label={`Open table ${table.table_number}`}
              >
                <span className="flex items-baseline gap-2">
                  <span className="font-semibold">Table {table.table_number}</span>
                  <span className="text-xs text-muted-foreground">{waited(since, now)}</span>
                </span>
                <span className="mt-0.5 block text-sm text-muted-foreground">{dishes}</span>
              </button>
              <Button
                size="sm"
                className="shrink-0 bg-copper-900 text-white hover:bg-copper-950"
                disabled={serving === table.active_order!.id}
                onClick={() => serve(table.active_order!.id)}
                aria-label={`Serve ${count} ${count === 1 ? "dish" : "dishes"} at table ${table.table_number}`}
              >
                {serving === table.active_order!.id ? <Loader2 className="h-4 w-4 animate-spin" /> : `Serve ${count}`}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
