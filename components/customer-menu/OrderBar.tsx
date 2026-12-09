// components/customer-menu/OrderBar.tsx
// The bar that stays at the bottom once a dish is picked, and the sheet it opens. It is "Your order"
// where guests can send orders from their phones, and "Your picks" (a list to show the waiter)
// where the restaurant hasn't turned that on.
// On the table's shared list the sheet also sends the order and shows what was sent, line by line; on a
// phone's own list it is a tidy list to show the waiter.
"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { ChevronLeft, ChevronRight, Pencil, Plus, ShoppingBag, X } from "lucide-react";
import { TakeawayPicker } from "./TakeawayPicker";
import ToGoBadge from "@/components/order/ToGoBadge";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { computeReceiptTotals } from "@/lib/utils/receipt";
import { Stepper } from "./AddControl";
import { DishImage } from "./DishCard";
import { formatPrice } from "./price";
import { MAX_NOTE, MAX_QTY, type OrderList, type PricedLine } from "./useOrderList";
import { AwaitingStaff, SentRounds } from "./OrderSent";
import { itemsThisRound, SCOPE_WORDS, whoSendsWords, groupByPerson, personName, shortName } from "./tableSessionApi";
import { sheetHandleClass, useDragToClose } from "./useDragToClose";
import { PersonHeading } from "./PersonHeading";

/** What the guest's list is called: an order only where it can be sent from the phone. */
export function listTitle(orderingEnabled: boolean, shared = false) {
  if (shared) return "Our order";
  return orderingEnabled ? "Your order" : "Your picks";
}

/**
 * What a guest reads where the restaurant has no ordering from phones, so nobody thinks a dish added here is an order:
 * one short line under the list, in Your picks. (The menu itself has no banner: the bar already says "Your picks".)
 */
export const NO_ORDERING_NOTICE = {
  list: "This is not an order. Show this list to your waiter.",
};

/** The bar and the sheet are there while there is a list to send or an order that was sent. */
export function hasList(order: OrderList): boolean {
  return order.lines.length > 0 || (order.shared?.rounds.length ?? 0) > 0;
}

export function OrderBar({
  order,
  orderingEnabled = false,
  gstRate = 0,
  serviceChargeRate = 0,
  onOpen,
}: {
  order: OrderList;
  orderingEnabled?: boolean;
  gstRate?: number;
  serviceChargeRate?: number;
  onOpen: () => void;
}) {
  if (!hasList(order)) return null;
  // Lines that can't be ordered stay in the list so the guest can remove them: the opener stays too.
  const nothingToOrder = order.lines.length > 0 && order.count === 0;
  // Everything was sent: the bar is the way back to the status of what the table ordered.
  const sentOnly = order.lines.length === 0 && !!order.shared;
  const dishes = sentOnly
    ? order.shared?.status === "awaiting_staff"
      ? "Waiting for staff"
      : SCOPE_WORDS.tableBill
    : nothingToOrder
      ? "Unavailable, please review"
      : order.shared
        ? order.shared.status === "awaiting_staff"
          ? `Waiting for staff · ${itemsThisRound(order.count)}`
          : itemsThisRound(order.count)
        : order.count === 1
          ? "1 item"
          : `${order.count} items`;
  // The same total as the order sheet (taxes included), so the two never disagree. While the first order waits for the
  // owner there is no bill yet, so it is what that order costs (not Nu. 0, which read as if nothing was sent).
  const waitingFirst = (order.shared?.rounds ?? [])
    .filter((r) => r.state === "waiting_owner" && r.waitingFor === "first_order")
    .flatMap((r) => r.lines)
    .reduce((sum, l) => sum + l.subtotal, 0);
  const total = sentOnly
    ? order.shared?.status === "awaiting_staff" && waitingFirst > 0
      ? computeReceiptTotals(waitingFirst, gstRate, serviceChargeRate).total
      : (order.shared?.sentTotal ?? 0)
    : computeReceiptTotals(order.total, gstRate, serviceChargeRate).total;
  // One slim button, the whole width: the count, what it does and the total in one tap target.
  // It stays clear of the dishes' + buttons because the page ends with room for it.
  return (
    // Solid page colour behind the button: Safari on iOS 26 tints its toolbar to the background of
    // a fixed bar at the bottom edge, and a see-through one makes it pick up the copper button.
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 bg-screen animate-in slide-in-from-bottom-full duration-200 motion-reduce:animate-none">
      {/* A soft fade above it, not a panel, so the dishes run right down to the button. */}
      <div
        aria-hidden
        className="absolute inset-x-0 bottom-full h-6 bg-gradient-to-t from-screen to-transparent"
      />
      <div className="relative mx-auto max-w-2xl px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2">
        <button
          type="button"
          onClick={onOpen}
          aria-haspopup="dialog"
          aria-label={
            nothingToOrder
              ? `${listTitle(orderingEnabled, !!order.shared)}, ${dishes}`
              : `${listTitle(orderingEnabled, !!order.shared)}, ${dishes}, ${formatPrice(total)}`
          }
          className="pointer-events-auto flex h-[3.25rem] w-full items-center gap-3 rounded-full bg-copper-700 px-6 text-white shadow-[0_6px_20px_-6px_rgba(94,59,30,0.55)] transition-[background-color,transform] hover:bg-copper-800 active:scale-[0.985] active:bg-copper-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
        >
          <span
            aria-live="polite"
            className="flex min-w-0 flex-1 items-center gap-2 text-left text-[0.9375rem]"
          >
            <span className="shrink-0 font-bold">{listTitle(orderingEnabled, !!order.shared)}</span>
            {/* A drawn dot: a text middle dot is too faint at this size. */}
            <span aria-hidden className="size-1 shrink-0 rounded-full bg-white/80" />
            <span className="truncate font-medium tabular-nums opacity-90">{dishes}</span>
          </span>
          <span className="flex items-center gap-1 text-base font-bold tabular-nums">
            {!nothingToOrder && formatPrice(total)}
            <ChevronRight className="-mr-1.5 size-5 opacity-80" aria-hidden />
          </span>
        </button>
      </div>
    </div>
  );
}

export function OrderSheet({
  order,
  tableNumber,
  orderingEnabled = false,
  gstRate = 0,
  serviceChargeRate = 0,
  open,
  onOpenChange,
  afterPicksNote,
  canToGo = false,
}: {
  order: OrderList;
  tableNumber: string;
  orderingEnabled?: boolean;
  /** Takeaway is on and the table can mark a dish: a dish on the list can be switched to takeaway. */
  canToGo?: boolean;
  /** Under "show this list to your waiter" on a phone's own list: the Call a waiter button, when calls are on. */
  afterPicksNote?: React.ReactNode;
  /** The restaurant's rates in percent; a charge at 0 isn't shown. */
  gstRate?: number;
  serviceChargeRate?: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const items =
    order.lines.length > 0 && order.count === 0
      ? "nothing available to order"
      : order.shared
        ? itemsThisRound(order.count)
        : order.count === 1
          ? "1 item"
          : `${order.count} items`;
  const shared = order.shared;
  // While the owner confirms the table, the screen to show staff sits above the list, which stays open: dishes can be
  // added meanwhile, they just cannot be sent until the owner answers.
  const awaiting = shared?.status === "awaiting_staff";
  // The unsent list: always on a phone's own list; on the table's list only while there are dishes on it.
  const showList = !shared || order.lines.length > 0;
  // The "Takeaway" button beside the guest's own name opens its own view in the sheet (TakeawayPicker) to choose which of
  // their dishes go. It is there while takeaway is on, or while a dish is already marked (taking the mark off is always
  // possible).
  const [picking, setPicking] = useState(false);
  const ownLines = order.lines.filter((l) => (l.mine ?? true) && !l.soldOut);
  const canPick = !!order.movePieces && ownLines.some((l) => canToGo || l.toGo);
  const goingPieces = ownLines.reduce((n, l) => (l.toGo ? n + l.qty : n), 0);
  const ownPieces = ownLines.reduce((n, l) => n + l.qty, 0);
  // The view closes by itself if its dishes go (the last one removed, or takeaway turned off with nothing marked).
  const pickingNow = picking && canPick && !!order.shared && showList;
  const captain = shared?.members.find((m) => m.isCaptain);
  const dragRef = useDragToClose(() => onOpenChange(false));
  // Same sums and rounding as the printed bill: both charges on the subtotal, to the chhertum.
  const bill = computeReceiptTotals(order.total, gstRate, serviceChargeRate);
  const hasCharges = bill.service_charge_rate > 0 || bill.gst_rate > 0;
  // The same sums for what has been sent.
  const sentBill = computeReceiptTotals(shared?.sentSubtotal ?? 0, gstRate, serviceChargeRate);
  // The one line whose note is being written here, and what's typed so far.
  const [editing, setEditing] = useState<string | null>(null);
  // Clearing the list asks first: one stray tap on a phone shouldn't lose every dish.
  const [confirmClear, setConfirmClear] = useState(false);
  // On the table's list: the dishes, or the people at the table (who the captain can remove).
  const [tab, setTab] = useState<"orders" | "guests">("orders");
  // The guest the captain is about to remove from the table (it takes one more tap).
  const [removingGuest, setRemovingGuest] = useState<number | null>(null);
  // While the Takeaway view is open it stands in for everything the Orders tab shows.
  const onOrders = (!shared || tab === "orders") && !pickingNow;
  // Each opening starts without the question showing (state adjusted during render).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setConfirmClear(false);
      setTab("orders");
      setPicking(false);
    }
  }
  const [draft, setDraft] = useState("");
  // Set when a note edit would join two lines above the limit: the editor stays open and says why.
  const [noteError, setNoteError] = useState<string | null>(null);
  // The friend's dish the captain is about to remove (it takes one more tap, plan 8.1).
  const [removing, setRemoving] = useState<string | null>(null);
  const startNote = (key: string, note: string | null) => {
    setEditing(key);
    setDraft(note ?? "");
    setNoteError(null);
  };
  const saveNote = () => {
    if (editing && !order.setNote(editing, draft)) {
      setNoteError(`This matches another line of the same dish, and together they pass ${MAX_QTY}. Lower one of them first.`);
      return;
    }
    setEditing(null);
  };

  // A plain function (not a component): it uses this sheet's note editing state, and a component made
  // inside another would start over on every keystroke.
  const renderLine = (line: PricedLine) => {
    const label = [line.item.name, line.size, line.toGo ? "takeaway" : null, line.note].filter(Boolean).join(", ");
    // On the table's list a friend's dish is read-only, except that the captain may remove it.
    const editable = line.editable !== false;
    const friend = order.shared && !line.mine && line.addedBy ? shortName(line.addedBy) : null;
    return (
      <li key={line.key} className="flex gap-3.5 py-4">
        <span className="relative size-16 shrink-0 overflow-hidden rounded-xl bg-stone-100">
          <DishImage src={line.item.image} kind={line.item.kind} sizes="64px" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <p className="min-w-0 text-[0.9375rem] font-semibold leading-snug text-text">{line.item.name}</p>
            {!line.soldOut && (
              <span className="shrink-0 text-[0.9375rem] font-bold tabular-nums text-text">
                {formatPrice(line.unitPrice * line.qty)}
              </span>
            )}
          </div>
          {/* The size and price on the left; on the right, in the space that was empty, the Takeaway mark (choosing which
              dishes go is done in the Takeaway view, opened from the button by the guest's name). */}
          <div className="mt-0.5 flex items-center justify-between gap-3">
            <p className="min-w-0 text-[0.8125rem] text-stone-500">
              {line.size && <span>{line.size} · </span>}
              {line.soldOut ? (
                <span className="font-semibold text-red-700">
                  {line.sizeGone ? "This size is no longer available, please remove" : "Sold out, please remove"}
                </span>
              ) : (
                <span className="tabular-nums">{formatPrice(line.unitPrice)} each</span>
              )}
            </p>
            {line.toGo && <ToGoBadge className="shrink-0" />}
          </div>
          {line.note && editing !== line.key && (
            <p className="mt-1 line-clamp-2 text-[0.8125rem] italic text-stone-600">&ldquo;{line.note}&rdquo;</p>
          )}
          {editing === line.key ? (
            // Written here when it was missed in the dish sheet, or to change it.
            <div className="mt-2">
              <textarea
                autoFocus
                rows={2}
                maxLength={MAX_NOTE}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setNoteError(null);
                }}
                aria-label={`Special request for ${line.item.name}`}
                placeholder={line.item.kind === "drink" ? "E.g. no ice, less sugar" : "E.g. less spicy, no onion"}
                className="block w-full resize-none rounded-xl border border-stone-200 bg-white px-3 py-2 text-base leading-snug text-text placeholder:text-stone-400 transition-colors focus:border-copper-700 focus:outline-none"
              />
              {noteError && (
                <p role="alert" className="mt-1.5 text-[0.8125rem] font-medium text-red-700">
                  {noteError}
                </p>
              )}
              <div className="mt-1.5 flex justify-end gap-1">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="h-9 rounded-full px-3 text-sm font-medium text-stone-600 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={saveNote}
                  className="h-9 rounded-full bg-copper-700 px-4 text-sm font-semibold text-white hover:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
                >
                  Save note
                </button>
              </div>
            </div>
          ) : (line.mine ?? true) ? (
            <div className="mt-2 flex items-center justify-between gap-3">
              {line.soldOut ? (
                <span />
              ) : (
                <button
                  type="button"
                  onClick={() => startNote(line.key, line.note)}
                  className="-ml-1 flex h-9 items-center gap-1.5 rounded-full px-1 text-[0.8125rem] font-semibold text-copper-800 hover:text-copper-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
                >
                  <Pencil className="size-3.5" strokeWidth={2.25} aria-hidden />
                  {line.note ? "Edit note" : "Add a note"}
                </button>
              )}
              <Stepper
                name={label}
                qty={line.qty}
                onChange={(qty) => {
                  // Removing the last dish closes the sheet for good, so adding a dish
                  // later doesn't pop it open again over the menu.
                  if (qty <= 0 && order.lines.length === 1) onOpenChange(false);
                  order.setQty(line.key, qty);
                }}
                className="h-9 bg-copper-50 shadow-none ring-0"
              />
            </div>
          ) : (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 text-[0.8125rem]">
              <span className="shrink-0 whitespace-nowrap font-semibold tabular-nums text-stone-600">× {line.qty}</span>
              {editable &&
                (removing === line.key ? (
                  <span role="group" aria-label={`Remove ${friend}'s ${line.item.name}?`} className="flex basis-full items-center justify-between gap-1">
                    <span className="min-w-0 text-stone-600">Remove {friend}&apos;s {line.item.name}?</span>
                    <span className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setRemoving(null)}
                      className="h-9 rounded-full px-2.5 font-medium text-stone-600 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
                    >
                      Keep
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRemoving(null);
                        if (order.lines.length === 1) onOpenChange(false);
                        order.setQty(line.key, 0);
                      }}
                      className="h-9 rounded-full bg-red-700 px-3 font-semibold text-white hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 focus-visible:ring-offset-2"
                    >
                      Remove
                    </button>
                    </span>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setRemoving(line.key)}
                    className="h-9 rounded-full px-2.5 font-semibold text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700"
                  >
                    Remove
                  </button>
                ))}
            </div>
          )}
        </div>
      </li>
    );
  };

  return (
    <Dialog.Root open={open && hasList(order)} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
        {/* z-[51]: see MenuItemSheet; the overlay and the sheet are separate portals. */}
        <Dialog.Content
          ref={dragRef}
          className="font-menu fixed inset-x-0 bottom-0 z-[51] mx-auto flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[1.75rem] bg-white shadow-[0_-8px_32px_rgba(4,4,3,0.18)] outline-none data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom data-[state=open]:duration-300 data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=closed]:duration-200 sm:inset-0 sm:m-auto sm:h-fit sm:max-h-[85dvh] sm:w-[calc(100%-3rem)] sm:rounded-[1.75rem]"
        >
          <span aria-hidden className={`${sheetHandleClass} mt-2 shrink-0 bg-stone-300`} />
          <div className="flex items-start justify-between gap-4 px-5 pb-2 pt-2">
            <div className="min-w-0">
              {pickingNow && (
                <button
                  type="button"
                  onClick={() => setPicking(false)}
                  className="-ml-2 mb-0.5 flex h-9 items-center gap-0.5 rounded-full pl-1 pr-2.5 text-sm font-semibold text-copper-800 hover:text-copper-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
                >
                  <ChevronLeft className="size-4" strokeWidth={2.5} aria-hidden />
                  Back to order
                </button>
              )}
              <Dialog.Title className="text-2xl font-extrabold tracking-[-0.02em] text-text">
                {pickingNow ? "Takeaway" : listTitle(orderingEnabled, !!order.shared)}
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-sm text-stone-600">
                {pickingNow ? (
                  <>
                    <span className="tabular-nums">{goingPieces}</span> of <span className="tabular-nums">{ownPieces}</span> to take away
                  </>
                ) : (
                  <>
                    Table {tableNumber}
                    {showList && ` · ${items}`}
                    {order.shared && ` · You are Guest ${order.shared.youGuestNumber}`}
                  </>
                )}
              </Dialog.Description>
            </div>
            <Dialog.Close
              aria-label="Close"
              className="-mr-1 flex size-11 shrink-0 items-center justify-center rounded-full bg-stone-100 text-stone-800 transition-colors hover:bg-stone-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
            >
              <X className="size-5" aria-hidden />
            </Dialog.Close>
          </div>

          {shared && !pickingNow && (
            <div role="tablist" aria-label="Our order" className="mx-5 mb-1 grid grid-cols-2 rounded-full bg-stone-100 p-1">
              {(["orders", "guests"] as const).map((name) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  aria-selected={tab === name}
                  onClick={() => setTab(name)}
                  className={`h-9 rounded-full text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 ${
                    tab === name ? "bg-white text-text shadow-sm" : "text-stone-600 hover:text-text"
                  }`}
                >
                  {name === "orders" ? "Orders" : `Guests (${shared.members.length})`}
                </button>
              ))}
            </div>
          )}

          <div data-sheet-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-none px-5">
            {shared && tab === "guests" && (
              <section aria-label="People at this table" className="pb-3">
                <ul className="divide-y divide-stone-100">
                  {shared.members.map((m) => (
                    <li key={m.guestNumber} className="flex min-h-12 items-center justify-between gap-3 py-1.5 text-[0.9375rem]">
                      {removingGuest === m.guestNumber ? (
                        <span role="group" aria-label={`Remove ${shortName(m)} from the table?`} className="flex flex-1 items-center justify-between gap-2">
                          <span className="min-w-0 text-stone-700">Remove {shortName(m)} from the table?</span>
                          <span className="flex shrink-0 items-center gap-1 text-sm">
                            <button
                              type="button"
                              onClick={() => setRemovingGuest(null)}
                              className="h-9 rounded-full px-3 font-medium text-stone-600 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
                            >
                              Keep
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRemovingGuest(null);
                                void shared.removeMember(m.guestNumber);
                              }}
                              className="h-9 rounded-full bg-red-700 px-3.5 font-semibold text-white hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 focus-visible:ring-offset-2"
                            >
                              Remove
                            </button>
                          </span>
                        </span>
                      ) : (
                        <>
                          <span className="min-w-0 truncate text-text">
                            {personName(m, shared.youGuestNumber)}
                            {m.isCaptain && <span className="ml-2 rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-600">holds the table</span>}
                          </span>
                          {m.canRemove && (
                            <button
                              type="button"
                              onClick={() => setRemovingGuest(m.guestNumber)}
                              className="h-9 shrink-0 rounded-full px-3 text-sm font-semibold text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700"
                            >
                              Remove
                            </button>
                          )}
                        </>
                      )}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[0.8125rem] text-stone-500">
                  Anyone here can let new people in. You can remove people who joined after you.
                </p>
              </section>
            )}
            {onOrders && awaiting && <AwaitingStaff tableNumber={tableNumber} />}
            {onOrders && shared?.notice && (
              <p role="status" className="mt-2 rounded-xl bg-copper-50 px-3.5 py-2.5 text-[0.8125rem] leading-relaxed text-copper-900">
                {shared.notice}
              </p>
            )}
            {onOrders && showList && groupByPerson(order.lines, order.shared?.youGuestNumber ?? 0).map((group) => (
              <section key={group.person?.guestNumber ?? "own"} aria-label={group.person && order.shared ? personName(group.person, order.shared.youGuestNumber) : undefined}>
                {order.shared && group.person && (
                  <div className="flex items-center justify-between gap-3 pt-3">
                    <h3 className="min-w-0 text-[0.8125rem] font-bold uppercase tracking-wide text-stone-500">
                      <PersonHeading person={group.person} youGuestNumber={order.shared.youGuestNumber} />
                    </h3>
                    {canPick && group.lines.some((l) => l.mine ?? true) && (
                      <button
                        type="button"
                        onClick={() => setPicking(true)}
                        className={cn(
                          // Small to look at; the invisible ::before keeps a 44px touch target around it.
                          "relative inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-semibold normal-case tracking-normal ring-1 transition-colors before:absolute before:-inset-x-1 before:-inset-y-2 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700",
                          "bg-white text-copper-800 ring-copper-500/50 hover:bg-copper-50 active:bg-copper-100",
                        )}
                      >
                        <ShoppingBag className="size-3" aria-hidden />
                        Takeaway
                        {goingPieces > 0 && (
                          <span className="ml-0.5 min-w-4 rounded-full bg-copper-700 px-1 text-center text-[0.6875rem] leading-4 tabular-nums text-white">
                            {goingPieces}
                          </span>
                        )}
                      </button>
                    )}
                  </div>
                )}
                <ul className="divide-y divide-stone-100">
                  {group.lines.map(renderLine)}
                </ul>
              </section>
            ))}

            {onOrders && showList && (
            <div className="flex items-center justify-between border-t border-stone-100 py-1">
              <Dialog.Close className="-ml-2 flex h-11 items-center gap-1.5 rounded-full px-2 text-sm font-semibold text-copper-800 hover:text-copper-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700">
                <Plus className="size-4" strokeWidth={2.5} aria-hidden />
                Add more dishes
              </Dialog.Close>
              {confirmClear ? (
                <div role="group" aria-label="Remove all dishes?" className="-mr-1 flex items-center gap-1">
                  <span className="mr-1 text-sm text-stone-600">{order.shared && !order.shared.isCaptain ? "Remove yours?" : "Remove all?"}</span>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="h-9 rounded-full px-3 text-sm font-medium text-stone-600 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
                  >
                    Keep
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      order.clear();
                      onOpenChange(false);
                    }}
                    className="h-9 rounded-full bg-red-700 px-3.5 text-sm font-semibold text-white hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 focus-visible:ring-offset-2"
                  >
                    Clear
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="-mr-2 h-11 rounded-full px-2 text-sm font-medium text-stone-500 transition-colors hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
                >
                  {order.shared && !order.shared.isCaptain ? "Clear my dishes" : "Clear list"}
                </button>
              )}
            </div>
            )}

            {onOrders && showList && hasCharges && (
              <section aria-label="Bill details" className="mb-4 rounded-2xl bg-stone-50 px-4 py-3.5">
                <dl className="space-y-2 text-[0.9375rem]">
                  <BillRow label="Subtotal" amount={bill.subtotal} />
                  {bill.service_charge_rate > 0 && (
                    <BillRow
                      label={`Service charge (${formatRate(bill.service_charge_rate)})`}
                      amount={bill.service_charge_amount}
                    />
                  )}
                  {bill.gst_rate > 0 && (
                    <BillRow label={`GST (${formatRate(bill.gst_rate)})`} amount={bill.gst_amount} />
                  )}
                </dl>
              </section>
            )}

            {pickingNow && order.movePieces && (
              <TakeawayPicker lines={ownLines} canToGo={canToGo} movePieces={order.movePieces} />
            )}
            {shared && tab === "orders" && !pickingNow && (
              <SentRounds
                rounds={shared.rounds}
                youGuestNumber={shared.youGuestNumber}
                dishFor={shared.dishFor}
                titled={showList}
                onUndo={shared.undoRound}
                onCancelLine={shared.cancelLine}
              />
            )}
            {onOrders && shared?.paying && (
              <p role="status" className="mb-3 rounded-xl bg-copper-50 px-3.5 py-3 text-sm leading-relaxed text-copper-900">
                Your order is closed. Pay at the counter when you&apos;re ready.
              </p>
            )}
            {onOrders && shared && !shared.paying && !showList && !awaiting && (
              <div className="flex items-center border-t border-stone-100 py-1">
                <Dialog.Close className="-ml-2 flex h-11 items-center gap-1.5 rounded-full px-2 text-sm font-semibold text-copper-800 hover:text-copper-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700">
                  <Plus className="size-4" strokeWidth={2.5} aria-hidden />
                  Add more dishes
                </Dialog.Close>
              </div>
            )}
            {/* Once everything is sent this page is the same clean list as before sending, with the same bill details. */}
            {onOrders && shared && !showList && !awaiting && shared.sentSubtotal !== null && hasCharges && (
              <section aria-label="Bill details" className="mb-4 rounded-2xl bg-stone-50 px-4 py-3.5">
                <dl className="space-y-2 text-[0.9375rem]">
                  <BillRow label="Subtotal" amount={sentBill.subtotal} />
                  {sentBill.service_charge_rate > 0 && (
                    <BillRow label={`Service charge (${formatRate(sentBill.service_charge_rate)})`} amount={sentBill.service_charge_amount} />
                  )}
                  {sentBill.gst_rate > 0 && <BillRow label={`GST (${formatRate(sentBill.gst_rate)})`} amount={sentBill.gst_amount} />}
                </dl>
              </section>
            )}
          </div>

          {pickingNow && (
            <div className="border-t border-stone-100 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3.5">
              <button
                type="button"
                onClick={() => setPicking(false)}
                className="flex h-12 w-full items-center justify-center rounded-full bg-copper-700 px-6 text-base font-bold text-white transition-colors hover:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
              >
                Done
              </button>
            </div>
          )}
          {/* Always in view: what the table will pay, and what to do with the list. */}
          <div hidden={pickingNow} className="border-t border-stone-100 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3.5">
            {shared && !showList ? (
              // Before the owner confirms the table nothing is on the bill yet, so there is no total to show.
              shared.sentTotal !== null && (
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-base font-bold text-text">
                  {SCOPE_WORDS.tableBill}
                  <span className="ml-1.5 text-[0.8125rem] font-medium text-stone-500">incl. taxes</span>
                </span>
                <span className="text-2xl font-extrabold tabular-nums tracking-[-0.02em] text-text">
                  {formatPrice(shared.sentTotal)}
                </span>
              </div>
              )
            ) : (
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-base font-bold text-text">
                  {shared ? "This round" : "Total"}
                  {(shared || hasCharges) && (
                    <span className="ml-1.5 text-[0.8125rem] font-medium text-stone-500">
                      {shared ? (hasCharges ? "to send, incl. taxes" : "to send") : "incl. taxes"}
                    </span>
                  )}
                </span>
                <span className="text-2xl font-extrabold tabular-nums tracking-[-0.02em] text-text">
                  {formatPrice(bill.total)}
                </span>
              </div>
            )}
            {!shared && (
              <p className="mt-2.5 rounded-xl bg-copper-50 px-3.5 py-2.5 text-[0.8125rem] leading-relaxed text-copper-900">
                {NO_ORDERING_NOTICE.list}
              </p>
            )}
            {!shared && afterPicksNote}
            {shared && showList && shared.canSend && (
              <>
                {shared.sendChoice && (
                  <div role="alert" className="mt-2.5 rounded-xl bg-copper-50 px-3.5 py-3 text-sm leading-relaxed text-copper-900">
                    <p className="font-semibold">
                      {shared.sendChoice.unavailable === 1 ? "1 dish cannot be ordered right now." : `${shared.sendChoice.unavailable} dishes cannot be ordered right now.`}
                    </p>
                    <p className="mt-0.5">
                      Send the other {shared.sendChoice.sendable === 1 ? "dish" : `${shared.sendChoice.sendable} dishes`}? The ones that cannot be ordered stay on your list.
                    </p>
                    <div className="mt-2.5 flex gap-2">
                      <button
                        type="button"
                        onClick={() => shared.send({ skipUnavailable: true })}
                        disabled={shared.sending}
                        className="h-10 flex-1 rounded-full bg-copper-700 px-4 text-sm font-bold text-white transition-colors hover:bg-copper-800 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
                      >
                        Send {shared.sendChoice.sendable === 1 ? "the other dish" : `the ${shared.sendChoice.sendable} dishes`}
                      </button>
                      <button
                        type="button"
                        onClick={shared.dismissSendChoice}
                        className="h-10 rounded-full px-4 text-sm font-semibold text-copper-900 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
                      >
                        Not now
                      </button>
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => shared.send()}
                  disabled={shared.sending || (order.count === 0 && !shared.sendUnsettled)}
                  className="mt-2.5 flex h-12 w-full items-center justify-center rounded-full bg-copper-700 px-6 text-base font-bold text-white transition-colors hover:bg-copper-800 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
                >
                  {shared.sending
                    ? "Sending..."
                    : shared.sendUnsettled && order.count === 0
                      ? "Check my last order"
                      : shared.status === "open"
                        ? "Send to kitchen"
                        : "Send order"}
                </button>
                {shared.status !== "open" && (
                  <p className="mt-2 text-[0.8125rem] leading-relaxed text-stone-600">
                    Staff will confirm your table first. Your order is saved while they do.
                  </p>
                )}
              </>
            )}
            {/* A send whose answer was lost, and nothing left on the list: the guest can still ask what became of it. */}
            {shared && !showList && !awaiting && shared.sendUnsettled && (
              <button
                type="button"
                onClick={() => shared.send()}
                disabled={shared.sending}
                className="mt-2.5 flex h-12 w-full items-center justify-center rounded-full bg-copper-700 px-6 text-base font-bold text-white transition-colors hover:bg-copper-800 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
              >
                {shared.sending ? "Checking..." : "Check my last order"}
              </button>
            )}
            {shared && showList && awaiting && (
              <p className="mt-3 rounded-xl bg-copper-50 px-3.5 py-2.5 text-[0.8125rem] leading-relaxed text-copper-900">
                You can keep adding dishes. They can be sent once staff confirm your table.
              </p>
            )}
            {shared && showList && !shared.canSend && !awaiting && (
              <p className="mt-3 rounded-xl bg-copper-50 px-3.5 py-2.5 text-[0.8125rem] leading-relaxed text-copper-900">
                {whoSendsWords(captain ? shortName(captain) : null, shared.status !== "open")}
              </p>
            )}
            {shared?.sendError && (
              <p role="alert" className="mt-2 text-sm font-medium text-red-700">
                {shared.sendError}
              </p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function BillRow({ label, amount }: { label: string; amount: number }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-stone-600">{label}</dt>
      <dd className="tabular-nums text-text">{formatPrice(amount)}</dd>
    </div>
  );
}

/** 5 -> "5%", 2.5 -> "2.5%". */
function formatRate(rate: number) {
  return `${Number.isInteger(rate) ? rate : rate.toFixed(1)}%`;
}
