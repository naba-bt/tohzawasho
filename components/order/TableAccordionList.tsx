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
import { Badge } from "@/components/ui/badge";
import OrderSummary from "./OrderSummary";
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
import { billCard } from "./billCard";

interface TableAccordionListProps {
  tables: TableWithOrder[];
  role: OrderRole;
  unreadCounts?: Record<string, number>;
  tableNotifications?: Record<string, OrderNotification[]>;
  onTableOpen?: (tableId: string) => void;
  onDismissTableNotification?: (tableId: string, notifId: string) => void;
  onClearTableNotifications?: (tableId: string) => void;
  onAddOrder: (tableId: string, tableNumber: string) => void;
  onEditOrder: (tableId: string, tableNumber: string, order: Order) => void;
  onTablePaid: () => void;
  onTableSwitched?: (orderId: string) => void;
  /** Tables that asked for their bill: table id to the time they asked (the owner's screen only). */
  billAsked?: Record<string, string>;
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
  billAsked = {},
}: TableAccordionListProps) {
  const [openTable, setOpenTable] = useState<string | undefined>(undefined);
  const [switchDialog, setSwitchDialog] = useState<{
    orderId: string;
    currentTableNumber: string;
    availableTables: Array<{ id: string; table_number: string }>;
  } | null>(null);

  // "Bill asked for, 3 min ago" moves on by itself.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (Object.keys(billAsked).length === 0) return;
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(clock);
  }, [billAsked]);

  // Auto-collapse a table that just had its order cleared (e.g. after payment)
  useEffect(() => {
    if (!openTable) return;
    const t = tables.find((t) => t.id === openTable);
    if (t && !t.active_order) setOpenTable(undefined);
  }, [tables, openTable]);

  if (tables.length === 0) {
    return (
      <div className="text-center py-16 text-muted-foreground">
        <p className="text-sm">No tables found.</p>
        <p className="text-xs mt-1">Add tables in the Tables section first.</p>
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
        {tables.map((table) => {
        const hasOrder = !!table.active_order;
        const unread = unreadCounts[table.id] ?? 0;
        const bill = billCard(hasOrder, billAsked[table.id], now);
        const availableTargetTables = tables
          .filter((t) => !t.active_order && t.id !== table.id)
          .map((t) => ({ id: t.id, table_number: t.table_number }));

        return (
          <AccordionItem
            key={table.id}
            value={table.id}
            className={cn(
              "border rounded-xl overflow-hidden transition-shadow",
              hasOrder && "border-primary/40 shadow-sm",
              bill.asked && "border-blue-400 ring-2 ring-blue-300",
            )}
          >
            <AccordionTrigger className="px-4 py-3 hover:no-underline hover:bg-muted/30">
              <div className="flex w-full items-center gap-3">
                {/* Occupancy indicator */}
                <Circle
                  className={cn(
                    "h-2.5 w-2.5 shrink-0",
                    bill.asked
                      ? "fill-blue-500 text-blue-500"
                      : hasOrder
                        ? "fill-green-500 text-green-500"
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
                          "inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors",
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
                            orderId: table.active_order!.id,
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
                            orderId: table.active_order!.id,
                            currentTableNumber: table.table_number,
                            availableTables: availableTargetTables,
                          });
                        }}
                        aria-label="Switch table"
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent className="bg-primary text-white">
                      {availableTargetTables.length > 0
                        ? "Switch table"
                        : "No empty table available"}
                    </TooltipContent>
                  </Tooltip>
                )}
                <div className="ml-auto flex items-center gap-2">
                  {/* Unread badge */}
                  {unread > 0 && (
                    <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold leading-none px-1 animate-bounce">
                      {unread > 9 ? "9+" : unread}
                    </span>
                  )}
                  {bill.asked ? (
                    <Badge variant="secondary" className="bg-blue-100 text-blue-800 text-xs h-5">
                      Bill asked for
                    </Badge>
                  ) : hasOrder ? (
                    <Badge
                      variant="secondary"
                      className="bg-green-100 text-green-700 text-xs h-5"
                    >
                      Occupied
                    </Badge>
                  ) : (
                    <span className="text-xs text-muted-foreground">Empty</span>
                  )}
                </div>
              </div>
            </AccordionTrigger>

            <AccordionContent>
              {bill.asked && (
                <p role="status" className="mb-3 rounded-md bg-blue-50 px-3 py-2 text-xs font-medium text-blue-900">
                  {bill.label}. {bill.hint}
                </p>
              )}
              {/* Missed notification history — visible until manually dismissed */}
              {(tableNotifications[table.id] ?? []).length > 0 && (
                <div className="space-y-1.5 mb-3">
                  {(tableNotifications[table.id] ?? []).map((n) => (
                    <div
                      key={n.id}
                      className={cn(
                        "flex items-center justify-between gap-2 rounded-md px-3 py-2 text-xs font-medium border",
                        n.variant === "info"
                          ? "bg-blue-50 border-blue-200 text-blue-800 dark:bg-blue-900/20 dark:border-blue-800 dark:text-blue-300"
                          : n.variant === "success"
                            ? "bg-green-50 border-green-200 text-green-800 dark:bg-green-900/20 dark:border-green-800 dark:text-green-300"
                            : "bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-900/20 dark:border-amber-800 dark:text-amber-300",
                      )}
                    >
                      <span>{n.message}</span>
                      <button
                        onClick={() =>
                          onDismissTableNotification?.(table.id, n.id)
                        }
                        className="shrink-0 opacity-60 hover:opacity-100 transition-opacity"
                        aria-label="Dismiss"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                  {(tableNotifications[table.id] ?? []).length > 1 && (
                    <button
                      className="text-xs text-muted-foreground hover:text-foreground transition-colors ml-auto block"
                      onClick={() => onClearTableNotifications?.(table.id)}
                    >
                      Clear all
                    </button>
                  )}
                </div>
              )}

              {hasOrder ? (
                /* ── Order summary view ── */
                <OrderSummary
                  order={table.active_order!}
                  role={role}
                  onEdit={() =>
                    onEditOrder(
                      table.id,
                      table.table_number,
                      table.active_order!,
                    )
                  }
                  onPaid={onTablePaid}
                />
              ) : (
                /* ── Empty table: show Add Order only for non-kitchen ── */
                <div className="flex gap-3 pt-1">
                  {!isStationRole(role) ? (
                    <Button
                      variant="outline"
                      className="w-full border-primary text-primary"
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
