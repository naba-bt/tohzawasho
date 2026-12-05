"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import SectionHeading from "./SectionHeading";
import { Button } from "@/components/ui/shadcn-button";
import { TableWithOrder } from "@/lib/types/order";
import { cn } from "@/lib/utils";
import { serveReadyDishes, type ShownLine } from "./serveReady";
import { waited } from "@/lib/utils/waited";
import { dishName } from "@/lib/utils/station-queue";
import { billTitle, billsOf } from "@/lib/utils/table-bills";

// On the All tab only this many show, so the kitchen and payment sections below stay on the screen. The To serve tab
// shows every table.
const FIRST = 6;

// A dish that has waited this long to be carried out is going cold: the time turns amber, then red.
const WARN_MIN = 5;
const LATE_MIN = 10;

// A row names every dish, wrapping onto more lines when it must: it is the list the waiter carries out, so it never
// hides one quietly. Only a very big order is cut, to its first few dishes and a count of the rest, so one table
// cannot push the others off the screen; tapping the row opens the table with them all.
const ALL_UP_TO = 6;
const CUT_TO = 5;
// How long a row has waited, in its left edge and its time: grey while it is fresh, then amber, then red.
const TONE = {
  late: { edge: "border-l-destructive", text: "text-destructive" },
  warn: { edge: "border-l-status-pay-dot", text: "text-status-pay-ink" },
  fresh: { edge: "border-l-border", text: "text-muted-foreground" },
} as const;

const NONE: ReadonlySet<string> = new Set();

// The dishes waiting to be carried out, by table, the longest wait first. It is read straight from the tables, so
// it is always true: a dish leaves the list the moment it is served, with nothing to dismiss. Each card names the
// dishes and has its own Serve button, so a waiter can clear the list without opening a single table.
export default function ReadyToServe({
  tables,
  onOpenTable,
  showAll: forceAll = false,
}: {
  tables: TableWithOrder[];
  /** Opens one bill: its id (a card's key). A table id also works, for the table's oldest bill. */
  onOpenTable: (billId: string) => void;
  /** The To serve tab: every table, no "Show all". */
  showAll?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  // Each table's Serve waits for its own answer: serving a second table must not wake the first one's button while
  // its request is still running.
  const [serving, setServing] = useState<ReadonlySet<string>>(NONE);
  // Lines this screen has just served, hidden at once: the row would otherwise wait for the live update (or the next
  // poll, when the live stream is down) with its Serve button still there, and a second tap gets an error. Every new
  // `tables` clears it, so the server's state wins and an Undo brings the rows back.
  const [served, setServed] = useState<ReadonlySet<string>>(NONE);
  const [servedFor, setServedFor] = useState(tables);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(clock);
  }, []);

  if (servedFor !== tables) {
    setServedFor(tables);
    setServed(NONE);
  }

  const rows = useMemo(() => {
    const list: Array<{
      table: TableWithOrder;
      /** The bill these dishes are on: a table with several groups has one row per bill that has something ready. */
      orderId: string;
      name: string;
      lines: Array<{ key: string; qty: number; name: string }>;
      // The lines as shown, for the served message; left out if a line has no id to match it by.
      shownLines?: ShownLine[];
      count: number;
      since: number;
      cooking: number;
    }> = [];
    for (const table of tables) {
      const bills = billsOf(table);
      for (const order of bills) {
      const ready = order.items.filter((i) => i.status === "ready" && !(i.line_id && served.has(i.line_id)));
      if (ready.length === 0) continue;
      const since = Math.min(
        ...ready.map((i) => (i.ready_at ? Date.parse(i.ready_at) : Date.parse(order.updated_at))),
      );
      const shownLines = ready.flatMap((i) => (i.line_id ? [{ line_id: i.line_id, quantity: i.quantity }] : []));
      list.push({
        table,
        orderId: order.id,
        // With one bill the table's name; with several, the bill's own ("Table 5 (since 8:05 pm)").
        name: bills.length > 1 ? billTitle(table.table_number, order.since) : `Table ${table.table_number}`,
        count: ready.reduce((n, i) => n + i.quantity, 0),
        // A Small and a Large Momo are different dishes to carry out, so the size is shown unless it is "Regular".
        lines: ready.map((i, idx) => ({ key: i.line_id ?? `${i.menu_item_id}-${idx}`, qty: i.quantity, name: dishName(i) })),
        shownLines: shownLines.length === ready.length ? shownLines : undefined,
        cooking: order.items
          .filter((i) => i.status === "pending" || i.status === "preparing")
          .reduce((n, i) => n + i.quantity, 0),
        since: Number.isFinite(since) ? since : Date.now(),
      });
      }
    }
    return list.sort((a, b) => a.since - b.since);
  }, [tables, served]);

  if (rows.length === 0) return null;

  const total = rows.reduce((n, r) => n + r.count, 0);
  const everything = forceAll || expanded;
  const shown = everything ? rows : rows.slice(0, FIRST);

  const serve = async (orderId: string, shownLines?: ShownLine[]) => {
    setServing((prev) => new Set(prev).add(orderId));
    const moved = await serveReadyDishes(orderId, shownLines);
    setServing((prev) => {
      const next = new Set(prev);
      next.delete(orderId);
      return next;
    });
    if (moved) setServed((prev) => new Set([...prev, ...moved]));
  };

  return (
    <section aria-label="Ready to serve">
      <SectionHeading
        title="Ready to serve"
        detail={`${rows.length} ${rows.length === 1 ? "table" : "tables"}, ${total} ${total === 1 ? "dish" : "dishes"}`}
      />
      {/* One row per table, longest wait first: the eye goes straight down, and Serve is in the same place on every row.
          The rows sit on one white card, like everything else on the warm page. */}
      <ul className="overflow-hidden rounded-xl border border-border/60 bg-background shadow-sm">
        {shown.map(({ orderId, name, lines, shownLines, count, since, cooking }) => {
          const minutes = Math.max(0, Math.floor((now - since) / 60000));
          const tone = minutes >= LATE_MIN ? TONE.late : minutes >= WARN_MIN ? TONE.warn : TONE.fresh;
          const isServing = serving.has(orderId);
          // The open button's name carries what the row shows, so a screen reader hears the dishes and the wait too.
          const openLabel =
            `${name}, ${minutes < 1 ? "ready just now" : `waited ${waited(since, now)}`}: ` +
            lines.map((line) => `${line.qty} × ${line.name}`).join(", ") +
            (cooking > 0 ? `; ${cooking} more cooking` : "") +
            ". Open table";
          return (
            <li
              key={orderId}
              suppressHydrationWarning
              className={cn(
                // The coloured edge says how long it has waited (grey, amber, red); the row lights up under the pointer so
                // the eye can follow it from the table to its Serve button.
                "flex items-center gap-3 border-b border-l-[3px] border-b-border/60 px-3 py-2.5 transition-colors last:border-b-0 hover:bg-muted/50 sm:gap-4",
                tone.edge,
              )}
            >
              <button
                type="button"
                onClick={() => onOpenTable(orderId)}
                aria-label={openLabel}
                aria-haspopup="dialog"
                // The wait in the label (and in the row's colour and time below) is read from the clock, which the server
                // and the browser read a moment apart: the minute can differ by one.
                suppressHydrationWarning
                className="flex min-w-0 flex-1 flex-col gap-1.5 rounded-md py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:items-start sm:gap-5"
              >
                {/* The table and how long it has waited, together: that is what the waiter needs to place the row. On a phone
                    they share one line, so the dishes below get the row's whole width. */}
                <span className="flex min-w-0 items-center gap-2 sm:block sm:w-28 sm:shrink-0">
                  <span className="truncate text-[0.9375rem] font-semibold sm:block">{name}</span>
                  <span
                    suppressHydrationWarning
                    className={cn("shrink-0 whitespace-nowrap text-xs font-semibold tabular-nums sm:mt-0.5 sm:block", tone.text)}
                  >
                    {waited(since, now)}
                  </span>
                </span>
                {/* Running text, not one line per dish: a few dishes stay on one line, and a big order wraps instead of
                    making every row a tall ticket. From sm up a dish never breaks across two lines; a phone is too narrow
                    for a long name to stay whole. */}
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium leading-snug text-foreground">
                    {(lines.length > ALL_UP_TO ? lines.slice(0, CUT_TO) : lines).map((line, i) => (
                      <span key={line.key}>
                        {i > 0 && <span className="font-normal text-muted-foreground"> · </span>}
                        <span className="sm:whitespace-nowrap">
                          <span className="font-semibold tabular-nums">{line.qty} ×</span> {line.name}
                        </span>
                      </span>
                    ))}
                    {lines.length > ALL_UP_TO && (
                      <span className="font-normal text-muted-foreground sm:whitespace-nowrap">
                        {" "}
                        · +{lines.length - CUT_TO} more, tap to see all
                      </span>
                    )}
                  </span>
                  {cooking > 0 && <span className="mt-0.5 block text-xs text-muted-foreground">{cooking} more cooking</span>}
                </span>
              </button>
              <Button
                className="min-w-[6.5rem] shrink-0"
                disabled={isServing}
                onClick={() => serve(orderId, shownLines)}
                aria-label={`Serve ${count} ${count === 1 ? "dish" : "dishes"} for ${name}`}
              >
                {isServing ? <Loader2 className="h-4 w-4 animate-spin" /> : `Serve ${count}`}
              </Button>
            </li>
          );
        })}
      </ul>
      {!forceAll && rows.length > FIRST && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="mt-2 min-h-9 rounded-md text-sm font-medium text-primary-ink underline-offset-4 hover:underline"
        >
          {expanded ? "Show fewer" : `Show all ${rows.length} tables`}
        </button>
      )}
    </section>
  );
}
