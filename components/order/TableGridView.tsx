"use client";

import { useState, useEffect } from "react";
import { ArrowLeftRight, ChevronDown, Circle, Plus, X } from "lucide-react";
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

interface TableGridViewProps {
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

export default function TableGridView({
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
}: TableGridViewProps) {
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

  const toggle = (id: string) => {
    const willOpen = openTable !== id;
    setOpenTable((prev) => (prev === id ? undefined : id));
    if (willOpen) onTableOpen?.(id);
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
    <TooltipProvider delayDuration={120}>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3 min-[1700px]:grid-cols-4 min-[2000px]:grid-cols-5 gap-4 items-start">
      {cards.map(({ key, table, bill }) => {
        const hasOrder = !!bill;
        const isOpen = openTable === key;
        // something ready to serve: the card is outlined in green so it is seen at a glance
        const hasReady = hasOrder && statusCounts(bill!.items).ready > 0;
        // an empty table cannot be opened to read its updates, so it never shows a count
        const unread = hasOrder ? (unreadCounts[key] ?? 0) : 0;
        const availableTargetTables = tables
          .filter((t) => t.id !== table.id)
          .map((t) => ({ id: t.id, table_number: t.table_number, hasBill: billsOf(t).length > 0 }))
          .sort((a, b) => Number(a.hasBill) - Number(b.hasBill));

        return (
          <div
            key={key}
            className={cn(
              "border rounded-xl overflow-hidden transition-all duration-200 bg-background",
              hasOrder ? "border-primary/40 shadow-sm" : "border-border/60",
              hasReady && "border-copper-900 ring-1 ring-copper-900",
              isOpen && "shadow-lg",
            )}
          >
            {/* Card header — clickable toggle (only interactive when occupied) */}
            <button
              className={cn(
                "w-full px-4 py-4 flex items-center justify-between text-left transition-colors",
                hasOrder
                  ? "hover:bg-muted/40 cursor-pointer"
                  : "cursor-default",
              )}
              onClick={() => hasOrder && toggle(key)}
            >
              <div className="flex min-w-0 items-center gap-3">
                {/* Status dot */}
                <Circle
                  className={cn(
                    "h-3 w-3 shrink-0",
                    hasOrder
                      ? "fill-copper-900 text-copper-900"
                      : "fill-muted-foreground/40 text-muted-foreground/40",
                  )}
                />

                {/* Table name */}
                <span className="font-bold text-base leading-tight whitespace-nowrap">
                  Table {table.table_number}
                </span>

                {/* Switch icon near table number (owner/waiter only) */}
                {hasOrder && !isStationRole(role) && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        role="button"
                        tabIndex={0}
                      className={cn(
                        "inline-flex h-9 w-9 items-center justify-center rounded-md transition-colors",
                        availableTargetTables.length > 0
                          ? "text-muted-foreground hover:text-foreground hover:bg-muted/50"
                          : "text-muted-foreground/40 cursor-not-allowed",
                      )}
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
              </div>

              <div className="ml-3 flex shrink-0 items-center gap-2">
                {/* Unread badge */}
                <UnreadBadge count={unread} />

                {/* The bill, or Empty */}
                {hasOrder ? (
                  !isStationRole(role) && (
                    <span className="text-sm font-semibold tabular-nums shrink-0">
                      Nu. {bill!.total.toFixed(2)}
                    </span>
                  )
                ) : (
                  <span className="text-xs text-muted-foreground shrink-0">
                    Empty
                  </span>
                )}

                <ChevronDown
                  className={cn(
                    "h-4 w-4 text-muted-foreground transition-transform duration-200 shrink-0",
                    !hasOrder && "invisible",
                    isOpen && "rotate-180",
                  )}
                />
              </div>
            </button>

            {/* What needs doing at this table */}
            {hasOrder && (
              <div className="px-4 pb-4 -mt-1">
                <TableStatusPills items={bill!.items} since={bill!.since} />
              </div>
            )}

            {/* Collapsed actions for empty tables */}
            {!isOpen && !hasOrder && (
              <div className="px-4 pb-4">
                {!isStationRole(role) ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full border-dashed text-muted-foreground hover:border-primary hover:text-primary-ink"
                    onClick={(e) => {
                      e.stopPropagation();
                      onAddOrder(table.id, table.table_number);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5 mr-1.5" />
                    Add Order
                  </Button>
                ) : (
                  <p className="text-xs text-muted-foreground text-center py-0.5">
                    Table is empty
                  </p>
                )}
              </div>
            )}

            {/* Expandable content */}
            {isOpen && (
              <div className="px-4 pb-5 border-t bg-muted/10">
                {/* Missed notification history — visible until manually dismissed */}
                {(tableNotifications[key] ?? []).length > 0 && (
                  <div className="pt-3 space-y-1.5">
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
                ) : !isStationRole(role) ? (
                  <div className="flex gap-3 pt-4">
                    <Button
                      variant="outline"
                      className="flex-1 border-primary text-primary-ink hover:bg-primary/5"
                      onClick={() => onAddOrder(table.id, table.table_number)}
                    >
                      <Plus className="h-4 w-4 mr-1.5" />
                      Add Order
                    </Button>
                    <Button variant="outline" className="flex-1" disabled>
                      Paid
                    </Button>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground text-center py-4">
                    Table is empty
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })}
      </div>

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
