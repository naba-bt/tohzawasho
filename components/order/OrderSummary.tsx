"use client";

import { useState, useTransition } from "react";
import { Edit, CheckCircle } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { Order, OrderRole } from "@/lib/types/order";
import { completePayment } from "@/lib/actions/order/actions";
import ItemStatusDropdown from "./ItemStatusDropdown";
import toast from "react-hot-toast";

interface OrderSummaryProps {
  order: Order;
  role: OrderRole;
  onEdit: () => void;
  onPaid: () => void;
}

export default function OrderSummary({
  order,
  role,
  onEdit,
  onPaid,
}: OrderSummaryProps) {
  const [isPayPending, startPayTransition] = useTransition();
  const [showPayConfirm, setShowPayConfirm] = useState(false);

  const gstRate = order.gst_rate ?? 0;
  const serviceChargeRate = order.service_charge_rate ?? 0;
  const subtotal = order.subtotal;
  const gstAmount = subtotal * (gstRate / 100);
  const serviceChargeAmount = subtotal * (serviceChargeRate / 100);
  const total = subtotal + gstAmount + serviceChargeAmount;

  const handleConfirmPaid = () => {
    setShowPayConfirm(false);
    startPayTransition(async () => {
      const result = await completePayment(order.id);
      if (result.success) {
        toast.success("Payment completed!");
        onPaid();
      } else {
        toast.error(result.error ?? "Failed to complete payment");
      }
    });
  };

  const isKitchen = role === "kitchen";
  const isOwner = role === "restaurant-owner";

  return (
    <div className="pt-4">
      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
        Order Summary
      </p>

      {/* Items */}
      <div className="space-y-3 mb-4">
        {order.items.map((item, idx) => (
          <div
            key={`${item.menu_item_id}-${item.size_id}-${idx}`}
            className="flex flex-col gap-1 text-sm"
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

              {/* Inline layout for waiter: price on same row */}
              {!isOwner && !isKitchen && (
                <span className="font-medium tabular-nums shrink-0">
                  Nu. {(item.unit_price * item.quantity).toFixed(2)}
                </span>
              )}

              {/* Status dropdown for owner and kitchen */}
              {(isOwner || isKitchen) && (
                <ItemStatusDropdown
                  orderId={order.id}
                  menuItemId={item.menu_item_id}
                  sizeId={item.size_id}
                  initialStatus={item.status}
                />
              )}
            </div>

            {/* Row 2: price below item name (owner only) */}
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

      {/* Totals - hidden for kitchen */}
      {!isKitchen && (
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

      {/* Actions - kitchen sees nothing, waiter sees Edit only, owner sees Edit + Paid */}
      {!isKitchen && (
        <div className="flex gap-3">
          <Button
            variant="outline"
            className={
              isOwner
                ? "flex-1 border-primary text-primary"
                : "w-full border-primary text-primary"
            }
            onClick={onEdit}
          >
            <Edit className="h-4 w-4 mr-1.5" />
            Edit
          </Button>

          {isOwner && (
            <Button
              className="flex-1 bg-green-600 hover:bg-green-700 text-white"
              onClick={() => setShowPayConfirm(true)}
              disabled={isPayPending}
            >
              <CheckCircle className="h-4 w-4 mr-1.5" />
              {isPayPending ? "Processing..." : "Paid"}
            </Button>
          )}
        </div>
      )}

      {/* Payment confirmation dialog - owner only */}
      {showPayConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-background rounded-xl shadow-xl p-6 max-w-sm w-full mx-4">
            <h3 className="font-semibold text-base mb-2">Confirm payment</h3>
            <p className="text-sm text-muted-foreground mb-1">
              Mark this order as paid?
            </p>
            <p className="text-xl font-bold mb-4">Nu. {total.toFixed(2)}</p>
            <div className="flex gap-3">
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => setShowPayConfirm(false)}
              >
                Cancel
              </Button>
              <Button
                className="flex-1 bg-green-600 hover:bg-green-700 text-white"
                onClick={handleConfirmPaid}
                disabled={isPayPending}
              >
                Confirm
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
