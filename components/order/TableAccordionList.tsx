"use client";

import { useState, useEffect } from "react";
import { ArrowLeftRight, Circle, Plus } from "lucide-react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/shadcn-button";
import { useCan } from "@/components/AuthProvider";
import OrderSummary from "./OrderSummary";
import TableStatusPills from "./TableStatusPills";
import SwitchTableDialog from "./SwitchTableDialog";
import { Order, OrderRole, TableWithOrder, isStationRole } from "@/lib/types/order";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { statusCounts } from "@/lib/utils/table-status";
import { billsOf, tableCards } from "@/lib/utils/table-bills";
import { Elapsed } from "@/components/ui/elapsed";

interface TableAccordionListProps {
  tables: TableWithOrder[];
  /** Every table, for the empty ones an order can move to when a filter hides some. Defaults to `tables`. */
  allTables?: TableWithOrder[];
  role: OrderRole;
  /** A table to open and scroll to (from the Ready to serve list or Find table); `at` makes the same table work twice. */
  reveal?: { id: string; at: number } | null;
  /** `newBill`: seat the next group at a table that already has one (a bill of its own). */
  onAddOrder: (tableId: string, tableNumber: string, newBill?: boolean) => void;
  onEditOrder: (tableId: string, tableNumber: string, order: Order) => void;
  onTablePaid: () => void;
  onTableSwitched?: (orderId: string) => void;
  /** Takeaway is switched on: food can be packed to take away from a table's bill. */
  takeawayEnabled?: boolean;
}

// A dish that has waited this long to be carried out is going cold (the same as the Ready to serve list).
const WARN_MIN = 5;
const LATE_MIN = 10;

// When the first of a table's ready dishes became ready, or null when none is.
function readySince(order: Order): number | null {
  const times = order.items
    .filter((i) => i.status === "ready")
    .map((i) => Date.parse(i.ready_at ?? order.updated_at))
    .filter(Number.isFinite);
  return times.length > 0 ? Math.min(...times) : null;
}

export default function TableAccordionList({
  tables,
  allTables = tables,
  role,
  reveal,
  onAddOrder,
  onEditOrder,
  onTablePaid,
  onTableSwitched,
  takeawayEnabled = false,
}: TableAccordionListProps) {
  const canAddTable = useCan("table:manage"); // the owner and a restaurant admin, or a waiter the owner has allowed
  const [openTable, setOpenTable] = useState<string | undefined>(undefined);
  const [switchDialog, setSwitchDialog] = useState<{
    orderId: string;
    currentTableNumber: string;
    availableTables: Array<{ id: string; table_number: string; hasBill?: boolean }>;
  } | null>(null);
  // The clock for how long ready dishes have waited.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(clock);
  }, []);

  // One card per bill (plan next-party 3.4); a table with no bill is one card of its own.
  const cards = tableCards(tables);

  // Auto-collapse a card whose bill is gone (e.g. after payment)
  useEffect(() => {
    if (!openTable) return;
    if (!tableCards(tables).some((c) => c.key === openTable)) setOpenTable(undefined);
  }, [tables, openTable]);

  // Open the table asked for (as the request arrives, not a render later) and bring it into view.
  // A table asked for opens its oldest bill's card (or the table's own card when it has none).
  // `reveal.id` is a bill's id (from a Ready to serve row) or a table's (Find table): the bill's own card first.
  const revealKey = reveal
    ? (cards.find((c) => c.key === reveal.id)?.key ?? cards.find((c) => c.table.id === reveal.id)?.key ?? reveal.id)
    : null;
  const [revealed, setRevealed] = useState(reveal);
  if (reveal !== revealed) {
    setRevealed(reveal);
    if (revealKey) setOpenTable(revealKey);
  }
  useEffect(() => {
    if (!reveal || !revealKey) return;
    const frame = requestAnimationFrame(() => {
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      document.getElementById(`table-row-${revealKey}`)?.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    });
    return () => cancelAnimationFrame(frame);
  }, [reveal, revealKey]);

  const askSwitch = (
    bill: Order,
    table: TableWithOrder,
    availableTables: Array<{ id: string; table_number: string; hasBill?: boolean }>,
  ) => {
    if (availableTables.length === 0) return;
    setSwitchDialog({
      orderId: bill.id,
      currentTableNumber: table.table_number,
      availableTables,
    });
  };

  if (tables.length === 0) {
    return (
      <div className="text-center py-16 text-muted-foreground">
        <p className="text-sm font-medium text-foreground">No tables yet.</p>
        <p className="mt-1 text-sm">
          Orders appear here as tables order.{" "}
          {canAddTable && (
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

  return (
    <>
      <Accordion
      type="single"
      collapsible
      value={openTable}
      onValueChange={(value) => {
        setOpenTable(value);
        // value is the new open item id, or "" when collapsed
      }}
      className="space-y-3"
    >
        {cards.map(({ key, table, bill }) => {
        const hasOrder = !!bill;
        // something ready to serve: the card is outlined in green so it is seen at a glance
        const hasReady = hasOrder && statusCounts(bill!.items).ready > 0;
        const availableTargetTables = allTables
          .filter((t) => t.id !== table.id)
          .map((t) => ({ id: t.id, table_number: t.table_number, hasBill: billsOf(t).length > 0 }))
          .sort((a, b) => Number(a.hasBill) - Number(b.hasBill));
        const since = hasReady ? readySince(bill!) : null;
        const minutes = since === null ? 0 : Math.max(0, Math.floor((now - since) / 60_000));

        return (
          <AccordionItem
            key={key}
            id={`table-row-${key}`}
            value={key}
            className={cn(
              "scroll-mt-20 border rounded-xl overflow-hidden transition-shadow",
              hasOrder && "border-primary/40 shadow-sm",
              hasReady && "border-copper-900 ring-1 ring-copper-900",
            )}
          >
            <AccordionTrigger className="px-4 py-3 hover:no-underline hover:bg-muted/30">
              <span className="flex w-full flex-wrap items-center gap-x-3 gap-y-2">
                {/* Occupancy indicator */}
                <Circle
                  aria-hidden="true"
                  className={cn(
                    "h-2.5 w-2.5 shrink-0",
                    hasOrder
                      ? "fill-copper-900 text-copper-900"
                      : "fill-muted text-muted-foreground",
                  )}
                />
                <span className="font-semibold text-sm">
                  Table {table.table_number}
                </span>
                {/* How long the first ready dish has waited at the pass: grey, then amber, then red as it goes cold. */}
                {since !== null && (
                  <span
                    // The server and the browser read the clock a moment apart, so the minute can differ by one.
                    suppressHydrationWarning
                    className={cn(
                      "whitespace-nowrap text-xs font-semibold tabular-nums",
                      minutes >= LATE_MIN
                        ? "text-destructive"
                        : minutes >= WARN_MIN
                          ? "text-status-pay-ink"
                          : "text-muted-foreground",
                    )}
                  >
                    {minutes < 1 ? "ready just now" : <>ready <Elapsed since={since} /></>}
                  </span>
                )}
                <span className="ml-auto flex items-center gap-2">
                  {/* Unread badge */}
                  {hasOrder ? (
                    !isStationRole(role) && (
                      <span className="text-sm font-semibold tabular-nums">
                        Nu. {bill!.total.toFixed(2)}
                      </span>
                    )
                  ) : (
                    <span className="text-xs text-muted-foreground">Empty</span>
                  )}
                </span>
                {/* What needs doing at this table */}
                {hasOrder && (
                  <TableStatusPills items={bill!.items} since={bill!.since} className="basis-full pl-[22px]" />
                )}
              </span>
            </AccordionTrigger>

            <AccordionContent>

              {hasOrder ? (
                /* ── Order summary view ── */
                <>
                  <OrderSummary
                    order={bill!}
                    role={role}
                    tableNumber={table.table_number}
                    onEdit={() => onEditOrder(table.id, table.table_number, bill!)}
                    onNewGroup={() => onAddOrder(table.id, table.table_number, true)}
                    onPaid={onTablePaid}
                    takeawayEnabled={takeawayEnabled}
                  />
                  {/* Moving the bill to another table is a real button in the open card, not one hidden inside the
                      card's header (a button inside a button, which screen readers skip). When it cannot be done the
                      reason is written beside it, since a phone never shows a tooltip. */}
                  {!isStationRole(role) && (
                    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-3">
                      <Button
                        type="button"
                        variant="outline"
                        className="h-11 md:h-9 coarse:h-11"
                        disabled={availableTargetTables.length === 0}
                        onClick={() => askSwitch(bill!, table, availableTargetTables)}
                      >
                        <ArrowLeftRight className="mr-1.5 h-4 w-4" aria-hidden="true" />
                        Switch table
                      </Button>
                      {availableTargetTables.length === 0 && (
                        <span className="text-xs text-muted-foreground">No other table to move to.</span>
                      )}
                    </div>
                  )}
                </>
              ) : (
                /* ── Empty table: show Add Order only for non-kitchen ── */
                <div className="flex gap-3 pt-1">
                  {!isStationRole(role) ? (
                    <Button
                      variant="outline"
                      className="w-full border-primary text-primary-ink"
                      onClick={() => onAddOrder(table.id, table.table_number)}
                    >
                      <Plus className="h-4 w-4 mr-1.5" />
                      Add Order
                    </Button>
                  ) : (
                    <p className="text-sm text-muted-foreground text-center w-full py-1">
                      Table is empty
                    </p>
                  )}
                </div>
              )}
            </AccordionContent>
          </AccordionItem>
          );
        })}
      </Accordion>

      {switchDialog && (
        <SwitchTableDialog
          open={!!switchDialog}
          orderId={switchDialog.orderId}
          currentTableNumber={switchDialog.currentTableNumber}
          availableTables={switchDialog.availableTables}
          onOpenChange={(open) => {
            if (!open) setSwitchDialog(null);
          }}
          onSwitched={onTableSwitched}
        />
      )}
    </>
  );
}
