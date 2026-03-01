"use client";

import { useState } from "react";
import { Circle, Plus } from "lucide-react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/shadcn-button";
import { Badge } from "@/components/ui/badge";
import OrderSummary from "./OrderSummary";
import { Order, OrderRole, TableWithOrder } from "@/lib/types/order";
import { cn } from "@/lib/utils";

interface TableAccordionListProps {
  tables: TableWithOrder[];
  role: OrderRole;
  onAddOrder: (tableId: string, tableNumber: string) => void;
  onEditOrder: (tableId: string, tableNumber: string, order: Order) => void;
  onTablePaid: () => void;
}

export default function TableAccordionList({
  tables,
  role,
  onAddOrder,
  onEditOrder,
  onTablePaid,
}: TableAccordionListProps) {
  const [openTable, setOpenTable] = useState<string | undefined>(undefined);

  if (tables.length === 0) {
    return (
      <div className="text-center py-16 text-muted-foreground">
        <p className="text-sm">No tables found.</p>
        <p className="text-xs mt-1">Add tables in the Tables section first.</p>
      </div>
    );
  }

  return (
    <Accordion
      type="single"
      collapsible
      value={openTable}
      onValueChange={setOpenTable}
      className="space-y-3"
    >
      {tables.map((table) => {
        const hasOrder = !!table.active_order;

        return (
          <AccordionItem
            key={table.id}
            value={table.id}
            className={cn(
              "border rounded-xl overflow-hidden transition-shadow",
              hasOrder && "border-primary/40 shadow-sm",
            )}
          >
            <AccordionTrigger className="px-4 py-3 hover:no-underline hover:bg-muted/30">
              <div className="flex items-center gap-3">
                {/* Occupancy indicator */}
                <Circle
                  className={cn(
                    "h-2.5 w-2.5 shrink-0",
                    hasOrder
                      ? "fill-green-500 text-green-500"
                      : "fill-muted text-muted-foreground",
                  )}
                />
                <span className="font-semibold text-sm">
                  Table {table.table_number}
                </span>
                {hasOrder && (
                  <Badge
                    variant="secondary"
                    className="bg-green-100 text-green-700 text-xs h-5 ml-1"
                  >
                    Occupied
                  </Badge>
                )}
              </div>
            </AccordionTrigger>

            <AccordionContent>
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
                  {role !== "kitchen" ? (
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
  );
}
