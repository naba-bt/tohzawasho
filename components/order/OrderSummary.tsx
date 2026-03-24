"use client";

import { useState, useMemo } from "react";
import { Edit, CheckCircle, ArrowLeftRight } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { Order, OrderRole, ItemStatus } from "@/lib/types/order";
import ItemStatusDropdown from "./ItemStatusDropdown";
import PaymentDialog from "./PaymentDialog";
import SwitchTableDialog from "./SwitchTableDialog";
import { cn } from "@/lib/utils";

interface OrderSummaryProps {
  order: Order;
  role: OrderRole;
  tableNumber: string;
  availableTargetTables: Array<{ id: string; table_number: string }>;
  onEdit: () => void;
  onPaid: () => void;
  onSwitched?: (orderId: string) => void;
}

export default function OrderSummary({
  order,
  role,
  tableNumber,
  availableTargetTables,
  onEdit,
  onPaid,
  onSwitched,
}: OrderSummaryProps) {
  const [showPayConfirm, setShowPayConfirm] = useState(false);
  const [showSwitchDialog, setShowSwitchDialog] = useState(false);

  const gstRate = order.gst_rate ?? 0;
  const serviceChargeRate = order.service_charge_rate ?? 0;
  const subtotal = order.subtotal;
  const gstAmount = subtotal * (gstRate / 100);
  const serviceChargeAmount = subtotal * (serviceChargeRate / 100);
  const total = subtotal + gstAmount + serviceChargeAmount;

  const isOwner = role === "restaurant-owner";
  const allServed = order.items.every((i) => i.status === "served");
  const unservedCount = order.items.filter((i) => i.status !== "served").length;

  // Sort items so the most actionable ones appear first for each role.
  // Kitchen: pending → preparing → ready → served (unfinished work first).
  // Waiter: ready items float to the top (need to be picked up ASAP).
  // Owner: unchanged.
  const STATUS_KITCHEN_ORDER: Record<ItemStatus, number> = {
    pending: 0,
    preparing: 1,
    ready: 2,
    served: 3,
  };
  const sortedItems = useMemo(() => {
    if (role === "kitchen") {
      return [...order.items].sort(
        (a, b) =>
          STATUS_KITCHEN_ORDER[a.status] - STATUS_KITCHEN_ORDER[b.status],
      );
    }
    if (role === "waiter") {
      return [...order.items].sort((a, b) => {
        const aScore = a.status === "ready" ? 0 : 1;
        const bScore = b.status === "ready" ? 0 : 1;
        return aScore - bScore;
      });
    }
    return order.items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.items, role]);

  return (
    <div className="pt-4">
      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
        Order Summary
      </p>

      {/* Items */}
      <div className="space-y-3 mb-4">
        {sortedItems.map((item, idx) => (
          <div
            key={item.line_id ?? `${item.menu_item_id}-${item.size_id}-${idx}`}
            className={cn(
              "flex flex-col gap-1 text-sm rounded-md transition-colors",
              // Highlight "ready" rows for waiter — jumps out visually when scanning
              role === "waiter" && item.status === "ready"
                ? "bg-blue-50 dark:bg-blue-900/20 -mx-2 px-2 py-1"
                : "",
            )}
          >
            {/* Row 1: name + (status dropdown for owner/kitchen) */}
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground min-w-0">
                {item.quantity}
                {" \u00d7 "}
                <span className="font-medium text-foreground">
                  {item.item_name}
                </span>
                {item.size_name !== "Regular" && (
                  <span className="ml-1 text-xs text-muted-foreground">
                    ({item.size_name})
                  </span>
                )}
              </span>

              {/* Status dropdown — all roles see it, but options are gated by role */}
              <ItemStatusDropdown
                orderId={order.id}
                lineId={item.line_id}
                menuItemId={item.menu_item_id}
                sizeId={item.size_id}
                initialStatus={item.status}
                role={role}
              />
            </div>

            {/* Row 2: price below item name — owner only */}
            {isOwner && (
              <span className="text-xs font-medium text-muted-foreground tabular-nums pl-0">
                = Nu. {(item.unit_price * item.quantity).toFixed(2)}
              </span>
            )}
          </div>
        ))}
      </div>

      {/* Special note */}
      {order.special_note &&
        (() => {
          const notes = order.special_note
            .split(/[,\n]+/)
            .map((n) => n.trim())
            .filter(Boolean);
          return (
            <div className="mb-4 flex gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-800 dark:bg-amber-900/20">
              <span className="mt-0.5 text-amber-500 shrink-0">
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              </span>
              <ul className="text-sm font-medium text-amber-800 dark:text-amber-300 leading-snug space-y-0.5 list-none">
                {notes.map((note, i) => (
                  <li key={i}>&bull; {note}</li>
                ))}
              </ul>
            </div>
          );
        })()}

      {/* Totals — owner only */}
      {isOwner && (
        <div className="border-t pt-4 space-y-2.5 mb-5">
          <div className="flex justify-between text-sm">
            <span className="text-muted-foreground">Subtotal</span>
            <span className="font-medium tabular-nums">
              Nu. {subtotal.toFixed(2)}
            </span>
          </div>

          <div className="flex justify-between text-sm">
            <span className="text-muted-foreground">
              GST {gstRate > 0 ? `(${gstRate}%)` : "(0%)"}
            </span>
            <span className="tabular-nums">
              {gstRate > 0 ? `Nu. ${gstAmount.toFixed(2)}` : "\u2014"}
            </span>
          </div>

          <div className="flex justify-between text-sm">
            <span className="text-muted-foreground">
              Service charge{" "}
              {serviceChargeRate > 0 ? `(${serviceChargeRate}%)` : "(0%)"}
            </span>
            <span className="tabular-nums">
              {serviceChargeRate > 0
                ? `Nu. ${serviceChargeAmount.toFixed(2)}`
                : "\u2014"}
            </span>
          </div>

          <div className="flex justify-between font-semibold text-base border-t pt-3 mt-1">
            <span>Total</span>
            <span className="tabular-nums">Nu. {total.toFixed(2)}</span>
          </div>
        </div>
      )}

      {/* Actions — owner and waiter can edit order; only owner can mark paid */}
      {(isOwner || role === "waiter") && (
        <>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => setShowSwitchDialog(true)}
              disabled={availableTargetTables.length === 0}
            >
              <ArrowLeftRight className="h-4 w-4 mr-1.5" />
              Switch
            </Button>

            <Button
              variant="outline"
              className="flex-1 border-primary text-primary"
              onClick={onEdit}
            >
              <Edit className="h-4 w-4 mr-1.5" />
              Edit
            </Button>

            {isOwner && (
              <Button
                className="flex-1 bg-primary hover:bg-primary/90 text-white disabled:opacity-50"
                onClick={() => setShowPayConfirm(true)}
                disabled={!allServed}
              >
                <CheckCircle className="h-4 w-4 mr-1.5" />
                {"Paid"}
              </Button>
            )}
          </div>
          {isOwner && !allServed && (
            <p className="text-xs text-muted-foreground mt-2 text-center">
              {unservedCount} item{unservedCount !== 1 ? "s" : ""} not yet
              served
            </p>
          )}
          {availableTargetTables.length === 0 && (
            <p className="text-xs text-muted-foreground mt-2 text-center">
              No empty table available for switching
            </p>
          )}
        </>
      )}

      {/* Payment dialog — owner only */}
      {showPayConfirm && (
        <PaymentDialog
          orderId={order.id}
          orderItems={order.items}
          totalAmount={total}
          onClose={() => setShowPayConfirm(false)}
          onSuccess={() => {
            setShowPayConfirm(false);
            onPaid();
          }}
        />
      )}

      {/* Switch table dialog — owner/waiter */}
      {showSwitchDialog && (
        <SwitchTableDialog
          open={showSwitchDialog}
          orderId={order.id}
          currentTableNumber={tableNumber}
          availableTables={availableTargetTables}
          onOpenChange={setShowSwitchDialog}
          onSwitched={onSwitched}
        />
      )}
    </div>
  );
}
