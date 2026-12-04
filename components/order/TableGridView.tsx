"use client";

import { useEffect, useState } from "react";
import { ArrowLeftRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import OrderSummary from "./OrderSummary";
import TableStatusPills from "./TableStatusPills";
import SwitchTableDialog from "./SwitchTableDialog";
import { Order, OrderRole, TableWithOrder, isStationRole } from "@/lib/types/order";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { statusCounts } from "@/lib/utils/table-status";
import { waited } from "@/lib/utils/waited";
import { billClock, billsOf, tableCards, type TableCard } from "@/lib/utils/table-bills";

interface TableGridViewProps {
  /** The tables to show (a filter may hide some). */
  tables: TableWithOrder[];
  /** Every table, for finding the open one and the empty ones an order can move to. Defaults to `tables`. */
  allTables?: TableWithOrder[];
  role: OrderRole;
  /** Group the tables by what needs doing (the page without a filter); a filtered page is one plain grid. */
  grouped?: boolean;
  /** The page shows the tables with something ready as its own Ready to serve list, so the grid leaves that group out. */
  serveList?: boolean;
  /** A column of requests sits beside the grid, so it has less room. */
  hasAside?: boolean;
  /** The card whose panel is open: a bill's id, or a table's id (its oldest bill). Owned by the page so the Ready to serve
   *  list can open a table too. */
  openTableId: string | null;
  onOpenTableChange: (key: string | null) => void;
  /** `newBill`: seat the next group at a table that already has one (a bill of its own). */
  onAddOrder: (tableId: string, tableNumber: string, newBill?: boolean) => void;
  onEditOrder: (tableId: string, tableNumber: string, order: Order) => void;
  onTablePaid: () => void;
  onTableSwitched?: (orderId: string) => void;
}

type Group = "serve" | "kitchen" | "pay" | "empty";

const GROUPS: Array<{ key: Group; title: string; hint: string }> = [
  { key: "serve", title: "Ready to serve", hint: "Dishes are waiting to be carried out" },
  { key: "kitchen", title: "In the kitchen", hint: "Still being made" },
  { key: "pay", title: "Ready to pay", hint: "Everything is served" },
  { key: "empty", title: "Empty tables", hint: "" },
];

function groupOf({ bill }: TableCard): Group {
  if (!bill) return "empty";
  const c = statusCounts(bill.items);
  if (c.ready > 0) return "serve";
  if (c.pending + c.preparing > 0) return "kitchen";
  return "pay";
}

// The tables as a grid of cards that never change size. A card shows what needs doing; tapping it opens the
// dishes of that bill in a panel, so nothing in the grid moves. Without a filter the cards are grouped by what they
// need (serve, kitchen, pay), so 25 tables read as three short lists and not one wall. A table holding two groups has a
// card per bill (plan next-party 3.4), each with the time its bill began so they can be told apart.
export default function TableGridView({
  tables,
  allTables = tables,
  role,
  grouped = false,
  serveList = false,
  hasAside = false,
  openTableId,
  onOpenTableChange,
  onAddOrder,
  onEditOrder,
  onTablePaid,
  onTableSwitched,
}: TableGridViewProps) {
  // A tick every half minute keeps the "12 min" on each card true without a new order arriving.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(clock);
  }, []);
  const [switchDialog, setSwitchDialog] = useState<{
    orderId: string;
    currentTableNumber: string;
    availableTables: Array<{ id: string; table_number: string; hasBill?: boolean }>;
  } | null>(null);

  const cards = tableCards(tables);
  const allCards = tableCards(allTables);
  // The open card: a bill by its id, or a table by its id (then its oldest bill).
  const open = openTableId
    ? (allCards.find((c) => c.key === openTableId && c.bill) ?? allCards.find((c) => c.table.id === openTableId && c.bill))
    : undefined;

  // A bill that was just closed (paid, written off, switched) has nothing left to show in its panel.
  useEffect(() => {
    if (openTableId && !open) onOpenTableChange(null);
  }, [openTableId, open, onOpenTableChange]);

  // A bill can move to any other table; one that already has a bill is listed after the empty ones and says so.
  const switchTargets = (table: TableWithOrder) =>
    allTables
      .filter((t) => t.id !== table.id)
      .map((t) => ({ id: t.id, table_number: t.table_number, hasBill: billsOf(t).length > 0 }))
      .sort((a, b) => Number(a.hasBill) - Number(b.hasBill));

  const askSwitch = ({ table, bill }: TableCard) => {
    const available = switchTargets(table);
    if (available.length === 0 || !bill) return;
    setSwitchDialog({ orderId: bill.id, currentTableNumber: table.table_number, availableTables: available });
  };

  if (tables.length === 0) {
    return (
      <div className="text-center py-16 text-muted-foreground">
        <p className="text-sm font-medium text-foreground">No tables yet.</p>
        <p className="mt-1 text-sm">
          Orders appear here as tables order.{" "}
          {role === "restaurant-owner" && (
            <Link
              href="/owner-dashboard/tables"
              className="font-medium text-primary-ink underline underline-offset-2"
            >
              Add a table
            </Link>
          )}
        </p>
      </div>
    );
  }

  const emptyCard = ({ table }: TableCard) => (
    <div
      key={table.id}
      className="flex min-h-[5.5rem] flex-col justify-between gap-3 rounded-xl border border-border/60 bg-background px-4 py-3"
    >
      <div className="flex items-center justify-between">
        <span className="font-semibold">Table {table.table_number}</span>
        <span className="text-xs text-muted-foreground">Empty</span>
      </div>
      {!isStationRole(role) ? (
        <Button
          variant="outline"
          size="sm"
          className="w-full border-dashed text-muted-foreground hover:border-primary hover:text-primary-ink"
          onClick={() => onAddOrder(table.id, table.table_number)}
        >
          <Plus className="mr-1.5 h-3.5 w-3.5" />
          Add Order
        </Button>
      ) : (
        <p className="py-0.5 text-center text-xs text-muted-foreground">Table is empty</p>
      )}
    </div>
  );

  const orderCard = ({ key, table, bill }: TableCard) => {
    const order = bill!;
    const counts = statusCounts(order.items);
    const hasReady = counts.ready > 0;
    const selected = open?.key === key;
    // Two groups at one table: each card says when its bill began.
    const shared = billsOf(table).length > 1;
    return (
      <button
        key={key}
        type="button"
        onClick={() => onOpenTableChange(key)}
        aria-haspopup="dialog"
        className={cn(
          "flex min-h-[5.5rem] flex-col justify-between gap-3 rounded-xl border bg-background px-4 py-3 text-left shadow-sm transition-[box-shadow,border-color] hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          // A table with something to carry out gets a faint copper tint; the rest stay plain. The chips say what.
          hasReady ? "border-primary/30 bg-primary/[0.04]" : "border-border/60",
          selected && "border-primary/50 ring-1 ring-primary/30",
        )}
      >
        <span className="flex w-full items-center justify-between gap-3">
          <span className="whitespace-nowrap font-semibold">Table {table.table_number}</span>
          {!isStationRole(role) && (
            <span className="whitespace-nowrap text-sm font-medium tabular-nums text-muted-foreground">
              Nu. {order.total.toFixed(2)}
            </span>
          )}
        </span>
        <span className="flex w-full flex-wrap items-end justify-between gap-x-2 gap-y-1.5">
          <TableStatusPills items={order.items} since={shared ? order.since : undefined} />
          <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
            {waited(Date.parse(order.created_at), now)}
          </span>
        </span>
      </button>
    );
  };

  const card = (c: TableCard) => (c.bill ? orderCard(c) : emptyCard(c));
  const gridClass = hasAside
    ? "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-2 min-[1500px]:grid-cols-3 min-[1900px]:grid-cols-4"
    : "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 min-[1900px]:grid-cols-5";

  return (
    <>
      {grouped ? (
        <div className="space-y-6">
          {GROUPS.map(({ key, title, hint }) => {
            if (key === "serve" && serveList) return null;
            const members = cards.filter((c) => groupOf(c) === key);
            if (members.length === 0) return null;
            return (
              <section key={key} aria-label={title}>
                <h2 className="mb-2.5 flex items-center gap-2 text-sm font-semibold">
                  {title}
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
                    {members.length}
                  </span>
                  {hint && <span className="hidden text-xs font-normal text-muted-foreground sm:inline">{hint}</span>}
                </h2>
                {key === "empty" ? (
                  // Empty tables are not work: a row of small buttons, not a card each.
                  <div className="flex flex-wrap gap-2">
                    {members.map(({ table: t }) =>
                      isStationRole(role) ? (
                        <span key={t.id} className="rounded-lg border border-dashed px-3 py-1.5 text-sm text-muted-foreground">
                          {t.table_number}
                        </span>
                      ) : (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => onAddOrder(t.id, t.table_number)}
                          aria-label={`Add order at table ${t.table_number}`}
                          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-dashed px-3 text-sm text-muted-foreground transition-colors hover:border-primary hover:text-primary-ink md:min-h-9"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {t.table_number}
                        </button>
                      ),
                    )}
                  </div>
                ) : (
                  <div className={gridClass}>{members.map(card)}</div>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <div className={gridClass}>{cards.map(card)}</div>
      )}

      <Dialog open={!!open} onOpenChange={(next) => !next && onOpenTableChange(null)}>
        <DialogContent className="max-w-md">
          {open?.bill && (
            <>
              <DialogHeader className="pr-8 text-left">
                <DialogTitle className="flex items-center gap-2">
                  Table {open.table.table_number}
                  {!isStationRole(role) && (
                    <button
                      type="button"
                      onClick={() => askSwitch(open)}
                      disabled={switchTargets(open.table).length === 0}
                      aria-label="Switch table"
                      title={switchTargets(open.table).length > 0 ? "Switch table" : "No other table"}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <ArrowLeftRight className="h-4 w-4" />
                    </button>
                  )}
                </DialogTitle>
                <DialogDescription>
                  {!isStationRole(role)
                    ? `Bill so far: Nu. ${open.bill.total.toFixed(2)}${billClock(open.bill.since) ? ` · since ${billClock(open.bill.since)}` : ""}`
                    : "Dishes at this table"}
                </DialogDescription>
              </DialogHeader>
              <OrderSummary
                order={open.bill}
                role={role}
                tableNumber={open.table.table_number}
                onEdit={() => {
                  onOpenTableChange(null);
                  onEditOrder(open.table.id, open.table.table_number, open.bill!);
                }}
                onNewGroup={() => {
                  onOpenTableChange(null);
                  onAddOrder(open.table.id, open.table.table_number, true);
                }}
                onPaid={onTablePaid}
              />
            </>
          )}
        </DialogContent>
      </Dialog>

      {switchDialog && (
        <SwitchTableDialog
          open={!!switchDialog}
          orderId={switchDialog.orderId}
          currentTableNumber={switchDialog.currentTableNumber}
          availableTables={switchDialog.availableTables}
          onOpenChange={(next) => {
            if (!next) setSwitchDialog(null);
          }}
          onSwitched={onTableSwitched}
        />
      )}
    </>
  );
}
