"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Banknote, ChevronDown, PackageOpen, Plus, Receipt, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { useCan } from "@/components/AuthProvider";
import { Order, OrderRole, ItemStatus, isManagerRole, isStationRole } from "@/lib/types/order";
import ItemStatusDropdown from "./ItemStatusDropdown";
import ToGoBadge from "./ToGoBadge";
import PackLeftoversDialog from "./PackLeftoversDialog";
import PaymentDialog from "./PaymentDialog";
import { serveReadyDishes } from "./serveReady";
import toast from "react-hot-toast";
import { cn } from "@/lib/utils";
import { groupLines, orderLineKey } from "@/lib/utils/group-lines";
import { DISH_ROW_ORDER, statusCounts } from "@/lib/utils/table-status";
import { useRouter } from "next/navigation";
import { attempt } from "@/lib/client/stale-build";
import { UNDO_MS } from "@/lib/utils/undo-window";
import WriteOffStep from "@/components/requests/WriteOffDialog";
import { chargesFor, fromCents, toCents } from "@/lib/billing/money";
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
  /** The write-off step, when the pop-up around this summary owns it: the pop-up's own header then carries the step's
   *  title and its Back button (top left), so the step does not repeat them. Left out, the summary keeps it itself. */
  writingOff?: boolean;
  onWritingOffChange?: (writingOff: boolean) => void;
  /** Takeaway is switched on: food can be packed to take away, with packaging added to this bill. */
  takeawayEnabled?: boolean;
  /** The "Pack for takeaway" dialog, when the pop-up's own ⋯ menu opens it; left out, the summary has its own button. */
  packing?: boolean;
  onPackingChange?: (packing: boolean) => void;
}

export default function OrderSummary({
  order,
  role,
  tableNumber,
  onEdit,
  onNewGroup,
  onPaid,
  writingOff: writingOffProp,
  onWritingOffChange,
  takeawayEnabled = false,
  packing: packingProp,
  onPackingChange,
}: OrderSummaryProps) {
  const router = useRouter();
  const [showPayConfirm, setShowPayConfirm] = useState(false);
  const [showTotals, setShowTotals] = useState(false);
  const [serving, setServing] = useState(false);
  const [writingOffOwn, setWritingOffOwn] = useState(false);
  const [packingOwn, setPackingOwn] = useState(false);
  const packing = packingProp ?? packingOwn;
  const setPacking = (next: boolean) => (onPackingChange ? onPackingChange(next) : setPackingOwn(next));
  const headerOwnsStep = writingOffProp !== undefined;
  const writingOff = headerOwnsStep ? writingOffProp : writingOffOwn;
  // Into the step the content slides in from the right, back to the bill from the left (none on the first paint).
  const [slideFrom, setSlideFrom] = useState<"left" | "right" | null>(null);
  // The bill's height when the step opens: the step keeps it, so the pop-up (or card) does not jump in size and the
  // step's buttons sit where the bill's were. Capped, so a very long bill does not leave a tall empty step.
  // Watched while the bill shows, since the pop-up's ⋯ menu can open the step from outside.
  const billView = useRef<HTMLDivElement>(null);
  const [stepHeight, setStepHeight] = useState<number | undefined>(undefined);
  useEffect(() => {
    const el = billView.current;
    if (writingOff || !el) return;
    const observer = new ResizeObserver(() => setStepHeight(Math.min(el.offsetHeight, window.innerHeight * 0.6)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [writingOff]);
  const setWritingOff = (next: boolean) => {
    setSlideFrom(next ? "right" : "left");
    if (headerOwnsStep) onWritingOffChange?.(next);
    else setWritingOffOwn(next);
  };
  // The pop-up's Back button changes the step from outside: slide that way too.
  const [seenStep, setSeenStep] = useState(writingOff);
  if (seenStep !== writingOff) {
    setSeenStep(writingOff);
    setSlideFrom(writingOff ? "right" : "left");
  }
  const slide = cn(
    slideFrom && "duration-200 ease-out animate-in fade-in motion-reduce:animate-none",
    slideFrom === "right" && "slide-in-from-right-6",
    slideFrom === "left" && "slide-in-from-left-6",
  );
  const [writeOffBusy, setWriteOffBusy] = useState(false);
  // Back from the write-off step puts the focus where it was: on "Write off this bill".
  const writeOffButton = useRef<HTMLButtonElement>(null);
  const wasWritingOff = useRef(false);
  useEffect(() => {
    if (wasWritingOff.current && !writingOff) writeOffButton.current?.focus();
    wasWritingOff.current = writingOff;
  }, [writingOff]);
  const openReceiptPage = (paymentId: string) => {
    const returnTo = encodeURIComponent("/owner-dashboard/order");
    router.push(`/receipt/${paymentId}?returnTo=${returnTo}`);
  };

  const gstRate = order.gst_rate ?? 0;
  const serviceChargeRate = order.service_charge_rate ?? 0;
  const subtotal = order.subtotal;
  // Each charge rounded half-up to 2 decimals, then added: the same figure as the stored total and the receipt.
  const { gst: gstAmount, service_charge: serviceChargeAmount, total: dishesTotal } = chargesFor(subtotal, gstRate, serviceChargeRate);
  // Packaging for food packed to take away: on top of the dishes, outside GST and the service charge.
  const packagingAmount = Number(order.packaging_amount ?? 0);
  const total = fromCents(toCents(dishesTotal) + toCents(packagingAmount));

  const isOwner = isManagerRole(role); // the owner or a restaurant admin
  // Money and closing a bill are separate permissions: the owner and a restaurant admin hold both, a waiter only what the
  // owner has granted (the server checks each action again).
  const canTakePayment = useCan("payment:record");
  const canWriteOff = useCan("session:write-off");
  const canEditOrder = useCan("order:edit");
  const canPack = takeawayEnabled && canEditOrder && order.payment_status === "pending" && order.kind !== "takeaway";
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
    await serveReadyDishes(order.id);
    setServing(false);
  };

  // Writing off: the step takes the bill's place in the same pop-up (or open card), not a second pop-up on top.
  if (writingOff) {
    return (
      <WriteOffStep
        className={slide}
        minHeight={stepHeight}
        titleInHeader={headerOwnsStep}
        tableNumber={tableNumber ?? ""}
        busy={writeOffBusy}
        tab={{
          total: order.total,
          waiting: order.items.filter((i) => i.status === "pending").reduce((n, i) => n + i.quantity, 0),
          preparing: order.items.filter((i) => i.status === "preparing").reduce((n, i) => n + i.quantity, 0),
          ready: readyCount,
          served: order.items.filter((i) => i.status === "served").reduce((n, i) => n + i.quantity, 0),
        }}
        onCancel={() => setWritingOff(false)}
        onConfirm={async (note) => {
          setWriteOffBusy(true);
          // The amount sent is the one the step showed: a bill that changed since is not written off.
          const called = await attempt(() => writeOffUnpaidTab({ orderId: order.id, note, expectedTotal: order.total }));
          setWriteOffBusy(false);
          if (!called.ok) {
            if (!called.stale) toast.error("We could not confirm that. Look at the table before you tap again.");
            return;
          }
          if (!called.value.success) {
            toast.error(called.value.error ?? "The bill was not written off.");
            setWritingOff(false);
            onPaid();
            return;
          }
          // a bill with nothing left on it is only closed: there was nothing to write off, so Transactions does not list it
          const where = tableNumber ? `Table ${tableNumber}: ` : "";
          toast.success(called.value.data.empty ? `${where}bill closed. Nothing was on it, so it is not on Transactions` : `${where}bill written off`);
          setWritingOff(false);
          onPaid();
        }}
      />
    );
  }

  // Subtotal, GST and service charge, opened from the total.
  const breakdown = (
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
      {packagingAmount > 0 && (
        <div className="flex justify-between">
          <span>Packaging</span>
          <span className="tabular-nums">Nu. {packagingAmount.toFixed(2)}</span>
        </div>
      )}
    </div>
  );
  const notServed = `${unservedCount} item${unservedCount !== 1 ? "s" : ""} not served yet`;

  return (
    <div ref={billView} className={cn("pt-4", slide)}>
      {canServeAll && (
        <Button
          onClick={serveAllReady}
          disabled={serving}
          className="mb-3 h-12 w-full rounded-xl bg-primary-strong text-base font-semibold text-white hover:bg-copper-800"
        >
          Serve all ready ({readyCount})
        </Button>
      )}
      {/* Items: one row each, a hairline between them */}
      <div className="mb-4 divide-y divide-border/60">
        {rows.map(({ line: item, quantity, members }, idx) => (
          <div
            key={item.line_id ?? `${item.menu_item_id}-${item.size_id}-${idx}`}
            className={cn(
              "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 py-2.5 text-sm transition-colors first:pt-0 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-x-4",
              // Highlight "ready" rows for waiter — jumps out visually when scanning
              role === "waiter" && item.status === "ready"
                ? "bg-blue-50 dark:bg-blue-900/20 -mx-2 px-2 py-1"
                : "",
            )}
          >
            {/* One line from 640px: the name, the price, then the status (the owner picks any status; kitchen and waiter
                get their one action button). On a phone the name takes the full width and the price and status share
                the line below. */}
            <span className="col-span-2 min-w-0 text-[0.9375rem] text-muted-foreground sm:col-span-1">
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
                {item.to_go && <ToGoBadge className="ml-2 align-middle" />}
            </span>

            {/* Status: last on the line from 640px, under the name on a phone */}
            <div className="col-start-2 row-start-2 justify-self-end sm:col-start-3 sm:row-start-1">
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

            {/* Price: whoever takes payment. Under the name on a phone, between the name and the status from 640px. */}
            {canTakePayment && (
              <span className="col-start-1 row-start-2 text-xs text-muted-foreground tabular-nums sm:col-start-2 sm:row-start-1 sm:text-right sm:text-sm">
                Nu. {(item.unit_price * quantity).toFixed(2)}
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

      {/* The total and the buttons. In the pop-up they stay pinned to its bottom edge, so a long bill scrolls under them
          and Paid, Edit and Write off are never pushed out of sight. */}
      <div
        className={cn(
          headerOwnsStep &&
            "sticky -bottom-6 z-10 -mx-6 -mb-6 border-t bg-background px-6 pb-4 pt-3 shadow-[0_-8px_16px_-12px_rgba(0,0,0,0.15)]",
        )}
      >
      {/* In the pop-up, one row: the total on the left (a tap opens its breakdown, above), Edit and Paid on the right,
          and what still holds Paid back said small under "Total". Low, so the dishes above keep the room. */}
      {headerOwnsStep && (isOwner || role === "waiter") && (
        <>
          {canTakePayment && showTotals && <div className="mb-3">{breakdown}</div>}
          {/* Food to take away is packed from here (it used to be only in the pop-up's ⋯ menu, where it was easy to miss). */}
          {canPack && (
            <button
              type="button"
              onClick={() => setPacking(true)}
              className="mb-2 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-md border border-dashed text-sm font-medium text-primary-ink transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9 coarse:min-h-11"
            >
              <PackageOpen className="size-4 shrink-0" aria-hidden="true" />
              Pack for takeaway
            </button>
          )}
          <div className="flex items-center gap-2">
            {canTakePayment ? (
              <button
                type="button"
                aria-expanded={showTotals}
                onClick={() => setShowTotals((open) => !open)}
                className="-ml-2 min-w-0 flex-1 rounded-md px-2 py-1 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="block truncate text-xs text-muted-foreground">
                  Total
                  {!allServed && (
                    <span id={`paid-reason-${order.id}`} className="font-medium text-status-pay-ink">
                      {" · "}
                      {notServed}
                    </span>
                  )}
                </span>
                <span className="flex items-center gap-1 text-lg font-semibold tabular-nums">
                  Nu. {total.toFixed(2)}
                  <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", showTotals && "rotate-180")} />
                </span>
              </button>
            ) : (
              <span className="flex-1" />
            )}
            {/* "Add dishes": what it is mostly for (a round more). The same page also changes or removes dishes the
                kitchen has not started. */}
            <Button variant="outline" className="h-11 w-36 shrink-0 border-primary px-4 text-primary-ink md:h-10 coarse:h-11" onClick={onEdit}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Add dishes
            </Button>
            {canTakePayment && (
              <Button
                className="h-11 w-36 shrink-0 px-4 md:h-10 coarse:h-11"
                onClick={() => setShowPayConfirm(true)}
                disabled={!allServed}
                aria-describedby={!allServed ? `paid-reason-${order.id}` : undefined}
              >
                <Banknote className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Paid
              </Button>
            )}
          </div>
        </>
      )}
      {/* Totals — whoever takes payment: one line, the breakdown opens on a tap */}
      {canTakePayment && !headerOwnsStep && (
        <div className={cn("mb-4", !headerOwnsStep && "border-t border-dashed pt-2")}>
          <button
            type="button"
            aria-expanded={showTotals}
            onClick={() => setShowTotals((open) => !open)}
            className="-mx-2 flex w-[calc(100%+1rem)] items-center justify-between rounded-md px-2 py-1.5 text-base font-semibold transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>Total</span>
            <span className="flex items-center gap-1.5 tabular-nums">
              Nu. {total.toFixed(2)}
              <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", showTotals && "rotate-180")} />
            </span>
          </button>
          {showTotals && breakdown}
        </div>
      )}

      {/* Actions — owner and waiter can edit order; only owner can mark paid */}
      {!headerOwnsStep && (isOwner || role === "waiter") && (
        <>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="flex-1 border-primary text-primary-ink"
              onClick={onEdit}
            >
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Add dishes
            </Button>

            {canTakePayment && (
              <Button
                className="flex-1"
                onClick={() => setShowPayConfirm(true)}
                disabled={!allServed}
                aria-describedby={!allServed ? `paid-reason-${order.id}` : undefined}
              >
                <Banknote className="mr-1.5 h-4 w-4" aria-hidden="true" />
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
              {notServed}
            </p>
          )}
          {/* The less common actions, as real buttons in one row under Edit and Paid: smaller and quieter than those
              two, so the eye goes to Paid first, but plainly things to tap. Write off is the one in red. */}
          {/* In the pop-up these live in its header's ⋯ menu instead (TableGridView), so only Edit and Paid are here. */}
          {!headerOwnsStep && (onNewGroup || canWriteOff || canPack) && (
            <div className="mt-4 flex gap-2.5 border-t border-dashed pt-4 [&>*]:flex-1">
              {canPack && (
                <Button type="button" variant="outline" className="h-11 gap-1.5 px-3 text-sm md:h-10 coarse:h-11" onClick={() => setPacking(true)}>
                  <PackageOpen className="size-3.5 shrink-0" aria-hidden="true" />
                  Pack for takeaway
                </Button>
              )}
              {onNewGroup && (
                <Button type="button" variant="outline" className="h-11 gap-1.5 px-3 text-sm md:h-10 coarse:h-11" onClick={onNewGroup}>
                  <UserPlus className="size-3.5 shrink-0" aria-hidden="true" />
                  New group
                </Button>
              )}
              {/* The owner can write off a bill that will not be paid (a walk-out, a mistake): it is kept on Transactions. */}
              {canWriteOff && (
                <Button
                  ref={writeOffButton}
                  type="button"
                  variant="outline"
                  onClick={() => setWritingOff(true)}
                  disabled={writeOffBusy}
                  className="h-11 gap-1.5 border-red-200 px-3 text-sm text-red-700 hover:bg-red-50 hover:text-red-800 md:h-10 coarse:h-11"
                >
                  <Receipt className="size-3.5 shrink-0" aria-hidden="true" />
                  Write off
                </Button>
              )}
            </div>
          )}
        </>
      )}
      </div>

      {canPack && (
        <PackLeftoversDialog open={packing} onOpenChange={setPacking} orderId={order.id} tableNumber={tableNumber} onSaved={onPaid} />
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
