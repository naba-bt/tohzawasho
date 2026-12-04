"use client";

import { useState, useMemo } from "react";
import { AlertCircle, Edit, CheckCircle, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { useCan } from "@/components/AuthProvider";
import { Order, OrderRole, ItemStatus, isManagerRole, isStationRole } from "@/lib/types/order";
import ItemStatusDropdown from "./ItemStatusDropdown";
import PaymentDialog from "./PaymentDialog";
import { serveTable, undoServe } from "@/lib/actions/station/actions";
import { cn } from "@/lib/utils";
import { groupLines, orderLineKey } from "@/lib/utils/group-lines";
import { DISH_ROW_ORDER, statusCounts } from "@/lib/utils/table-status";
import { useRouter } from "next/navigation";
import { attempt } from "@/lib/client/stale-build";
import { UNDO_MS } from "@/lib/utils/undo-window";
import toast from "react-hot-toast";
import WriteOffDialog from "@/components/requests/WriteOffDialog";
import { writeOffUnpaidTab } from "@/lib/actions/session/actions";

interface OrderSummaryProps {
  order: Order;
  role: OrderRole;
  /** The table's number, for the write-off question ("Write off Table 4's bill?"). */
  tableNumber?: string;
  onEdit: () => void;
  /** Another group sat down at this table: a new order on a bill of its own (plan next-party 3.4, D30). */
  onNewGroup?: () => void;
  /** The bill left the table: paid, or written off. The list is read again. */
  onPaid: () => void;
}

export default function OrderSummary({
  order,
  role,
  tableNumber,
  onEdit,
  onNewGroup,
  onPaid,
}: OrderSummaryProps) {
  const router = useRouter();
  const [showPayConfirm, setShowPayConfirm] = useState(false);
  const [showTotals, setShowTotals] = useState(false);
  const [serving, setServing] = useState(false);
  const [writingOff, setWritingOff] = useState(false);
  const [writeOffBusy, setWriteOffBusy] = useState(false);
  const openReceiptPage = (paymentId: string) => {
    const returnTo = encodeURIComponent("/owner-dashboard/order");
    router.push(`/receipt/${paymentId}?returnTo=${returnTo}`);
  };

  const gstRate = order.gst_rate ?? 0;
  const serviceChargeRate = order.service_charge_rate ?? 0;
  const subtotal = order.subtotal;
  const gstAmount = subtotal * (gstRate / 100);
  const serviceChargeAmount = subtotal * (serviceChargeRate / 100);
  const total = subtotal + gstAmount + serviceChargeAmount;

  const isOwner = isManagerRole(role); // the owner or a restaurant admin
  // Money and closing a bill are separate permissions: the owner and a restaurant admin hold both, a waiter only what the
  // owner has granted (the server checks each action again).
  const canTakePayment = useCan("payment:record");
  const canWriteOff = useCan("session:manage");
  const allServed = order.items.every((i) => i.status === "served");
  // portions, like the pills in the card header
  const unservedCount = order.items.filter((i) => i.status !== "served").reduce((n, i) => n + i.quantity, 0);

  // Sort items so the most actionable ones appear first for each role.
  // Kitchen: pending → preparing → ready → served (unfinished work first).
  // Owner and waiter: ready → pending → preparing → served.
  const STATUS_KITCHEN_ORDER: Record<ItemStatus, number> = {
    pending: 0,
    preparing: 1,
    ready: 2,
    served: 3,
  };
  const sortedItems = useMemo(() => {
    if (isStationRole(role)) {
      return [...order.items].sort(
        (a, b) =>
          STATUS_KITCHEN_ORDER[a.status] - STATUS_KITCHEN_ORDER[b.status],
      );
    }
    // Owner and waiter: what they act on first (ready to serve), then not started, preparing, and served last.
    return [...order.items].sort((a, b) => DISH_ROW_ORDER[a.status] - DISH_ROW_ORDER[b.status]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.items, role]);

  // The same dish in the same state is one row with a count (the lines behind it are unchanged).
  const rows = useMemo(() => groupLines(sortedItems, orderLineKey), [sortedItems]);

  // "Serve all ready": every ready dish of this table, both stations, in one tap, with an Undo.
  const readyCount = statusCounts(order.items).ready;
  const canServeAll = (isOwner || role === "waiter") && readyCount > 0;
  const serveAllReady = async () => {
    setServing(true);
    const called = await attempt(() => serveTable({ order_id: order.id }));
    setServing(false);
    // An old build is told by the update banner; otherwise the server could not be reached and nothing was confirmed.
    if (!called.ok) {
      if (!called.stale) toast.error("We could not confirm that. Look at the table before you tap again.");
      return;
    }
    const result = called.value;
    if (!result.success) {
      toast.error(result.error);
      return;
    }
    toast.custom(
      (t) => (
        <div
          className={cn(
            "flex items-center gap-3 rounded-full bg-gray-900 py-2 pl-4 pr-2 text-sm text-white shadow-lg",
            t.visible ? "animate-in fade-in" : "opacity-0",
          )}
        >
          <span>
            {result.movedLineIds.length === 1 ? "1 dish served" : `${result.movedLineIds.length} dishes served`}
          </span>
          <button
            onClick={async () => {
              toast.dismiss(t.id);
              const undone = await undoServe({ order_id: order.id, line_ids: result.movedLineIds, at: result.at });
              if (!undone.success) toast.error(undone.error);
            }}
            className="rounded-full bg-white px-4 py-1 font-semibold text-gray-900"
          >
            Undo
          </button>
        </div>
      ),
      { duration: UNDO_MS },
    );
  };

  return (
    <div className="pt-4">
      {canServeAll && (
        <Button
          onClick={serveAllReady}
          disabled={serving}
          className="mb-3 h-12 w-full rounded-xl bg-copper-900 text-base font-semibold text-white hover:bg-copper-950"
        >
          Serve all ready ({readyCount})
        </Button>
      )}
      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
        Order Summary
      </p>

      {/* Items */}
      <div className="space-y-3 mb-4">
        {rows.map(({ line: item, quantity, members }, idx) => (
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
            {/* Row 1: name + status (the owner picks any status; kitchen and waiter get their one action button) */}
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground min-w-0">
                {quantity}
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

              {/* Status — the owner picks any of the four; kitchen and bar staff move theirs on their own screens too */}
              <ItemStatusDropdown
                orderId={order.id}
                lineId={item.line_id}
                lineIds={members.length > 1 ? members.flatMap((m) => (m.line_id ? [m.line_id] : [])) : undefined}
                menuItemId={item.menu_item_id}
                sizeId={item.size_id}
                initialStatus={item.status}
                role={role}
                label={`${quantity} \u00d7 ${item.item_name}`}
                itemName={item.item_name}
              />
            </div>

            {/* Row 2: price below item name — whoever takes payment */}
            {canTakePayment && (
              <span className="text-xs font-medium text-muted-foreground tabular-nums pl-0">
                = Nu. {(item.unit_price * quantity).toFixed(2)}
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

      {/* Totals — whoever takes payment: one line, the breakdown opens on a tap */}
      {canTakePayment && (
        <div className="border-t border-dashed pt-2 mb-4">
          <button
            type="button"
            aria-expanded={showTotals}
            onClick={() => setShowTotals((open) => !open)}
            className="flex w-full items-center justify-between py-1.5 text-base font-semibold"
          >
            <span>Total</span>
            <span className="flex items-center gap-1.5 tabular-nums">
              Nu. {total.toFixed(2)}
              <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", showTotals && "rotate-180")} />
            </span>
          </button>
          {showTotals && (
            <div className="space-y-1.5 pb-1 text-sm text-muted-foreground">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span className="tabular-nums">Nu. {subtotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>GST {gstRate > 0 ? `(${gstRate}%)` : "(0%)"}</span>
                <span className="tabular-nums">{gstRate > 0 ? `Nu. ${gstAmount.toFixed(2)}` : "\u2014"}</span>
              </div>
              <div className="flex justify-between">
                <span>Service charge {serviceChargeRate > 0 ? `(${serviceChargeRate}%)` : "(0%)"}</span>
                <span className="tabular-nums">
                  {serviceChargeRate > 0 ? `Nu. ${serviceChargeAmount.toFixed(2)}` : "\u2014"}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Actions — owner and waiter can edit order; only owner can mark paid */}
      {(isOwner || role === "waiter") && (
        <>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="flex-1 border-primary text-primary-ink"
              onClick={onEdit}
            >
              <Edit className="h-4 w-4 mr-1.5" />
              Edit
            </Button>

            {canTakePayment && (
              <Button
                className="flex-1"
                onClick={() => setShowPayConfirm(true)}
                disabled={!allServed}
                aria-describedby={!allServed ? `paid-reason-${order.id}` : undefined}
              >
                <CheckCircle className="h-4 w-4 mr-1.5" />
                {"Paid"}
              </Button>
            )}
          </div>
          {canTakePayment && !allServed && (
            <p
              id={`paid-reason-${order.id}`}
              className="mt-2 flex items-center justify-center gap-1.5 text-sm text-muted-foreground"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {unservedCount} item{unservedCount !== 1 ? "s" : ""} not served yet
            </p>
          )}
          {onNewGroup && (
            <button
              type="button"
              onClick={onNewGroup}
              className="mt-2 block w-full py-2 text-center text-sm font-medium text-primary-ink underline-offset-2 hover:underline"
            >
              A new group: new bill
            </button>
          )}
          {/* The owner can write off a bill that will not be paid (a walk-out, a mistake): it is kept on Transactions. */}
          {canWriteOff && (
            <button
              type="button"
              onClick={() => setWritingOff(true)}
              disabled={writeOffBusy}
              className="mt-2 block w-full py-2 text-center text-sm font-medium text-red-700 underline-offset-2 hover:underline disabled:opacity-40"
            >
              Write off this bill
            </button>
          )}
        </>
      )}

      {writingOff && (
        <WriteOffDialog
          tableNumber={tableNumber ?? ""}
          tab={{
            total: order.total,
            waiting: order.items.filter((i) => i.status === "pending").reduce((n, i) => n + i.quantity, 0),
            preparing: order.items.filter((i) => i.status === "preparing").reduce((n, i) => n + i.quantity, 0),
            ready: readyCount,
            served: order.items.filter((i) => i.status === "served").reduce((n, i) => n + i.quantity, 0),
          }}
          onCancel={() => setWritingOff(false)}
          onConfirm={async (note) => {
            setWritingOff(false);
            setWriteOffBusy(true);
            // The amount sent is the one the dialog showed: a bill that changed since is not written off.
            const called = await attempt(() => writeOffUnpaidTab({ orderId: order.id, note, expectedTotal: order.total }));
            setWriteOffBusy(false);
            if (!called.ok) {
              if (!called.stale) toast.error("We could not confirm that. Look at the table before you tap again.");
              return;
            }
            if (!called.value.success) {
              toast.error(called.value.error ?? "The bill was not written off.");
              onPaid();
              return;
            }
            // a bill with nothing left on it is only closed: there was nothing to write off, so Transactions does not list it
            const where = tableNumber ? `Table ${tableNumber}: ` : "";
            toast.success(called.value.data.empty ? `${where}bill closed. Nothing was on it, so it is not on Transactions` : `${where}bill written off`);
            onPaid();
          }}
        />
      )}

      {/* Payment dialog — owner only */}
      {showPayConfirm && (
        <PaymentDialog
          orderId={order.id}
          orderItems={order.items}
          totalAmount={total}
          onClose={() => setShowPayConfirm(false)}
          onSuccess={(paymentId) => {
            setShowPayConfirm(false);
            if (paymentId) {
              // Leaving the page, so no need to refresh the table list first.
              openReceiptPage(paymentId);
              return;
            }
            toast("Payment recorded. Open the bill from Transactions.");
            onPaid();
          }}
        />
      )}
    </div>
  );
}
