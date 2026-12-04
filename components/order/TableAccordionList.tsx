"use client";

import { useState, useEffect } from "react";
import { ArrowLeftRight, Circle, Plus, X } from "lucide-react";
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
import { OrderNotification } from "./OrderNotificationBanner";
import { Order, OrderRole, TableWithOrder, isStationRole } from "@/lib/types/order";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import Link from "next/link";
import UnreadBadge from "./UnreadBadge";
import { statusCounts } from "@/lib/utils/table-status";
import { billsOf, tableCards } from "@/lib/utils/table-bills";

interface TableAccordionListProps {
  tables: TableWithOrder[];
  role: OrderRole;
  // The three below are kept per card: a bill's id (an empty table has none).
  unreadCounts?: Record<string, number>;
  tableNotifications?: Record<string, OrderNotification[]>;
  onTableOpen?: (key: string) => void;
  onDismissTableNotification?: (key: string, notifId: string) => void;
  onClearTableNotifications?: (key: string) => void;
  onAddOrder: (tableId: string, tableNumber: string, newBill?: boolean) => void;
  onEditOrder: (tableId: string, tableNumber: string, order: Order) => void;
  onTablePaid: () => void;
  onTableSwitched?: (orderId: string) => void;
}

export default function TableAccordionList({
  tables,
  role,
  unreadCounts = {},
  tableNotifications = {},
  onTableOpen,
  onDismissTableNotification,
  onClearTableNotifications,
  onAddOrder,
  onEditOrder,
  onTablePaid,
  onTableSwitched,
}: TableAccordionListProps) {
  const canAddTable = useCan("table:manage"); // the owner and a restaurant admin, or a waiter the owner has allowed
  const [openTable, setOpenTable] = useState<string | undefined>(undefined);
  const [switchDialog, setSwitchDialog] = useState<{
    orderId: string;
    currentTableNumber: string;
    availableTables: Array<{ id: string; table_number: string; hasBill?: boolean }>;
  } | null>(null);

  // One card per bill (plan next-party 3.4); a table with no bill is one card of its own.
  const cards = tableCards(tables);

  // Auto-collapse a card whose bill is gone (e.g. after payment)
  useEffect(() => {
    if (!openTable) return;
    if (!tableCards(tables).some((c) => c.key === openTable)) setOpenTable(undefined);
  }, [tables, openTable]);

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
    <TooltipProvider delayDuration={120}>
      <Accordion
      type="single"
      collapsible
      value={openTable}
      onValueChange={(value) => {
        setOpenTable(value);
        // value is the new open item id, or "" when collapsed
        if (value) onTableOpen?.(value);
      }}
      className="space-y-3"
    >
        {cards.map(({ key, table, bill }) => {
        const hasOrder = !!bill;
        // something ready to serve: the card is outlined in green so it is seen at a glance
        const hasReady = hasOrder && statusCounts(bill!.items).ready > 0;
        // an empty table cannot be opened to read its updates, so it never shows a count
        const unread = hasOrder ? (unreadCounts[key] ?? 0) : 0;
        const availableTargetTables = tables
          .filter((t) => t.id !== table.id)
          .map((t) => ({ id: t.id, table_number: t.table_number, hasBill: billsOf(t).length > 0 }))
          .sort((a, b) => Number(a.hasBill) - Number(b.hasBill));

        return (
          <AccordionItem
            key={key}
            value={key}
            className={cn(
              "border rounded-xl overflow-hidden transition-shadow",
              hasOrder && "border-primary/40 shadow-sm",
              hasReady && "border-copper-900 ring-1 ring-copper-900",
            )}
          >
            <AccordionTrigger className="px-4 py-3 hover:no-underline hover:bg-muted/30">
              <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-2">
                {/* Occupancy indicator */}
                <Circle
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
                {hasOrder && !isStationRole(role) && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        role="button"
                        tabIndex={0}
                        className={cn(
                          "inline-flex h-11 w-11 md:h-8 md:w-8 items-center justify-center rounded-md transition-colors",
                          availableTargetTables.length > 0
                            ? "text-muted-foreground hover:text-foreground hover:bg-muted/50"
                            : "text-muted-foreground/40 cursor-not-allowed",
                        )}
                        onPointerDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (availableTargetTables.length === 0) return;
                          setSwitchDialog({
                            orderId: bill!.id,
                            currentTableNumber: table.table_number,
                            availableTables: availableTargetTables,
                          });
                        }}
                        onKeyDown={(e) => {
                          if (e.key !== "Enter" && e.key !== " ") return;
                          e.preventDefault();
                          e.stopPropagation();
                          if (availableTargetTables.length === 0) return;
                          setSwitchDialog({
                            orderId: bill!.id,
                            currentTableNumber: table.table_number,
                            availableTables: availableTargetTables,
                          });
                        }}
                        aria-label="Switch table"
                      >
                        <ArrowLeftRight className="h-4 w-4" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent className="bg-primary-strong text-white">
                      {availableTargetTables.length > 0
                        ? "Switch table"
                        : "No empty table available"}
                    </TooltipContent>
                  </Tooltip>
                )}
                <div className="ml-auto flex items-center gap-2">
                  {/* Unread badge */}
                <UnreadBadge count={unread} />
                  {hasOrder ? (
                    !isStationRole(role) && (
                      <span className="text-sm font-semibold tabular-nums">
                        Nu. {bill!.total.toFixed(2)}
                      </span>
                    )
                  ) : (
                    <span className="text-xs text-muted-foreground">Empty</span>
                  )}
                </div>
                {/* What needs doing at this table */}
                {hasOrder && (
                  <TableStatusPills items={bill!.items} since={bill!.since} className="basis-full pl-[22px]" />
                )}
              </div>
            </AccordionTrigger>

            <AccordionContent>
              {/* Missed notification history — visible until manually dismissed */}
              {(tableNotifications[key] ?? []).length > 0 && (
                <div className="space-y-1.5 mb-3">
                  {(tableNotifications[key] ?? []).map((n) => (
                    <div
                      key={n.id}
                      className={cn(
                        "flex items-center justify-between gap-2 rounded-md px-3 py-2 text-xs font-medium border",
                        n.variant === "info"
                          ? "bg-blue-50 border-blue-200 text-blue-800 dark:bg-blue-900/20 dark:border-blue-800 dark:text-blue-300"
                          : n.variant === "success"
                            ? "bg-copper-50 border-copper-200 text-copper-900 dark:bg-green-900/20 dark:border-green-800 dark:text-green-300"
                            : "bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-900/20 dark:border-amber-800 dark:text-amber-300",
                      )}
                    >
                      <span>{n.message}</span>
                      <button
                        onClick={() =>
                          onDismissTableNotification?.(key, n.id)
                        }
                        className="shrink-0 opacity-60 hover:opacity-100 transition-opacity"
                        aria-label="Dismiss"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                  {(tableNotifications[key] ?? []).length > 1 && (
                    <button
                      className="text-xs text-muted-foreground hover:text-foreground transition-colors ml-auto block"
                      onClick={() => onClearTableNotifications?.(key)}
                    >
                      Clear all
                    </button>
                  )}
                </div>
              )}

              {hasOrder ? (
                /* ── Order summary view ── */
                <OrderSummary
                  order={bill!}
                  role={role}
                  tableNumber={table.table_number}
                  onEdit={() =>
                    onEditOrder(
                      table.id,
                      table.table_number,
                      bill!,
                    )
                  }
                  onNewGroup={() => onAddOrder(table.id, table.table_number, true)}
                  onPaid={onTablePaid}
                />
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
    </TooltipProvider>
  );
}
