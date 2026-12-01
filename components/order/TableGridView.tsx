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
  /** The table whose panel is open. Owned by the page so the Ready to serve list can open a table too. */
  openTableId: string | null;
  onOpenTableChange: (tableId: string | null) => void;
  onAddOrder: (tableId: string, tableNumber: string) => void;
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

function groupOf(table: TableWithOrder): Group {
  const order = table.active_order;
  if (!order) return "empty";
  const c = statusCounts(order.items);
  if (c.ready > 0) return "serve";
  if (c.pending + c.preparing > 0) return "kitchen";
  return "pay";
}

// The tables as a grid of cards that never change size. A card shows what needs doing; tapping it opens the
// dishes of that table in a panel beside the grid, so nothing in the grid moves. Without a filter the tables are
// grouped by what they need (serve, kitchen, pay), so 25 tables read as three short lists and not one wall.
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
    availableTables: Array<{ id: string; table_number: string }>;
  } | null>(null);

  const open = openTableId ? allTables.find((t) => t.id === openTableId) : undefined;

  // A table that just had its order cleared (paid, switched) has nothing left to show in its panel.
  useEffect(() => {
    if (open && !open.active_order) onOpenTableChange(null);
  }, [open, onOpenTableChange]);

  const switchTargets = (table: TableWithOrder) =>
    allTables
      .filter((t) => !t.active_order && t.id !== table.id)
      .map((t) => ({ id: t.id, table_number: t.table_number }));

  const askSwitch = (table: TableWithOrder) => {
    const available = switchTargets(table);
    if (available.length === 0 || !table.active_order) return;
    setSwitchDialog({
      orderId: table.active_order.id,
      currentTableNumber: table.table_number,
      availableTables: available,
    });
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

  const emptyCard = (table: TableWithOrder) => (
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

  const orderCard = (table: TableWithOrder) => {
    const order = table.active_order!;
    const counts = statusCounts(order.items);
    const hasReady = counts.ready > 0;
    const toPay = order.items.length > 0 && counts.ready + counts.pending + counts.preparing === 0;
    const selected = openTableId === table.id;
    return (
      <button
        key={table.id}
        type="button"
        onClick={() => onOpenTableChange(table.id)}
        aria-haspopup="dialog"
        className={cn(
          "flex min-h-[5.5rem] flex-col justify-between gap-3 rounded-xl border bg-background px-4 py-3 text-left shadow-sm transition-[box-shadow,border-color] hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          // A table with something to carry out is tinted green and one waiting for its bill teal; the rest stay
          // plain. The status chips say what.
          hasReady
            ? "border-status-ready-dot/30 bg-status-ready-soft/40"
            : toPay
              ? "border-status-pay-dot/30 bg-status-pay-soft/30"
              : "border-border/60",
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
          <TableStatusPills items={order.items} />
          <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
            {waited(Date.parse(order.created_at), now)}
          </span>
        </span>
      </button>
    );
  };

  const card = (table: TableWithOrder) => (table.active_order ? orderCard(table) : emptyCard(table));
  const gridClass = hasAside
    ? "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-2 min-[1500px]:grid-cols-3 min-[1900px]:grid-cols-4"
    : "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 min-[1900px]:grid-cols-5";

  return (
    <>
      {grouped ? (
        <div className="space-y-6">
          {GROUPS.map(({ key, title, hint }) => {
            if (key === "serve" && serveList) return null;
            const members = tables.filter((t) => groupOf(t) === key);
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
                    {members.map((t) =>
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
        <div className={gridClass}>{tables.map(card)}</div>
      )}

      <Dialog open={!!open?.active_order} onOpenChange={(next) => !next && onOpenTableChange(null)}>
        <DialogContent className="max-w-md">
          {open?.active_order && (
            <>
              <DialogHeader className="pr-8 text-left">
                <DialogTitle className="flex items-center gap-2">
                  Table {open.table_number}
                  {!isStationRole(role) && (
                    <button
                      type="button"
                      onClick={() => askSwitch(open)}
                      disabled={switchTargets(open).length === 0}
                      aria-label="Switch table"
                      title={switchTargets(open).length > 0 ? "Switch table" : "No empty table available"}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <ArrowLeftRight className="h-4 w-4" />
                    </button>
                  )}
                </DialogTitle>
                <DialogDescription>
                  {!isStationRole(role)
                    ? `Bill so far: Nu. ${open.active_order.total.toFixed(2)}`
                    : "Dishes at this table"}
                </DialogDescription>
              </DialogHeader>
              <OrderSummary
                order={open.active_order}
                role={role}
                onEdit={() => {
                  onOpenTableChange(null);
                  onEditOrder(open.id, open.table_number, open.active_order!);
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
