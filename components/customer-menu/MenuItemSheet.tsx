// components/customer-menu/MenuItemSheet.tsx
// Dish details as a bottom sheet (a centred card on wider screens), with the size, the quantity and
// "Add to order" (or "Add to picks" where the restaurant has no ordering from phones). Radix Dialog gives Escape to close, focus trap, background scroll lock and the
// dialog role.
"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Check, ShoppingBag, X } from "lucide-react";
import { useState, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { Stepper } from "./AddControl";
import { MenuItem } from "@/lib/types/menu";
import { DishImage } from "./DishCard";
import { MAX_NOTE, cleanNote } from "./useOrderList";
import { sheetHandleClass, useDragToClose } from "./useDragToClose";
import VegMark from "./VegMark";
import { formatPrice, priceSummary, sizePrice } from "./price";

interface MenuItemSheetProps {
  item: MenuItem | null;
  onClose: () => void;
  /** Holds the element to refocus on close (the dish row that opened the sheet). */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** True where guests can send orders from their phones; false where the dish only goes on their picks list. */
  ordering: boolean;
  /** Adds the dish to the order (or the picks list); size is null for a dish with one size, note null when empty. */
  onAdd: (item: MenuItem, size: string | null, qty: number, note: string | null, toGo: boolean) => void;
  /** The guest may mark the dish to take away (takeaway is on, and this is the table's order). */
  canToGo?: boolean;
  /** The restaurant's menu without a table (plan next-party 3.8): the dish and its prices only, nothing to add. */
  viewOnly?: boolean;
}

export default function MenuItemSheet({
  item,
  onClose,
  returnFocusRef,
  ordering,
  onAdd,
  canToGo = false,
  viewOnly = false,
}: MenuItemSheetProps) {
  return (
    <Dialog.Root open={item !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
        {item && (
          <SheetBody
            key={item.id}
            item={item}
            ordering={ordering}
            viewOnly={viewOnly}
            canToGo={canToGo}
            onClose={onClose}
            onAdd={(size, qty, note, toGo) => {
              onAdd(item, size, qty, note, toGo);
              onClose();
            }}
            onCloseAutoFocus={(event) => {
              const target = returnFocusRef?.current;
              if (!target) return;
              event.preventDefault();
              target.focus({ preventScroll: true });
            }}
          />
        )}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function SheetBody({
  item,
  ordering,
  viewOnly,
  canToGo,
  onClose,
  onAdd,
  onCloseAutoFocus,
}: {
  item: MenuItem;
  ordering: boolean;
  viewOnly: boolean;
  canToGo: boolean;
  onClose: () => void;
  onAdd: (size: string | null, qty: number, note: string | null, toGo: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { from, sizeCount } = priceSummary(item);
  const available = item.isAvailable ?? true;
  // view only: the dish and its prices, no quantity, note or Add
  const canAdd = available && !viewOnly;
  // Several sizes: the cheapest is picked to start with, so Add never waits on a choice.
  const cheapest =
    item.sizes.find((size) => sizePrice(item, size) === from) ?? item.sizes[0] ?? null;
  const [size, setSize] = useState<string | null>(sizeCount > 1 ? cheapest : null);
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const [toGo, setToGo] = useState(false);
  const unit = (size ? sizePrice(item, size) : undefined) ?? from;
  const noteId = `note-${item.id}`;
  const dragRef = useDragToClose(onClose);

  return (
    <Dialog.Content
      ref={dragRef}
      onCloseAutoFocus={onCloseAutoFocus}
      // Focus the sheet itself, not its first field: on a phone, focusing the note box would pop
      // the keyboard up over the dish.
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        (event.currentTarget as HTMLElement | null)?.focus();
      }}
      /* Without a description, opt out of aria-describedby (Radix warns otherwise). */
      {...(item.description ? {} : { "aria-describedby": undefined })}
      /* z-[51]: the overlay and this card are separate portals, and their order in the page is
         not guaranteed (a closing overlay can outlive the card), so the card must always stack
         above the overlay or the screen just goes dark.
         Phones: a bottom sheet. Wider screens: a centred card (inset-0 + m-auto + h-fit centres
         it without a transform, so the enter animation can use its own translate). */
      className="font-menu fixed inset-x-0 bottom-0 z-[51] mx-auto flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[1.75rem] bg-white shadow-[0_-8px_32px_rgba(4,4,3,0.18)] outline-none data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom data-[state=open]:duration-300 data-[state=open]:ease-out data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=closed]:duration-200 sm:inset-0 sm:m-auto sm:h-fit sm:max-h-[88dvh] sm:w-[calc(100%-3rem)] sm:rounded-[1.75rem] sm:shadow-[0_16px_48px_rgba(4,4,3,0.22)] sm:data-[state=open]:slide-in-from-bottom-4 sm:data-[state=open]:zoom-in-95 sm:data-[state=closed]:slide-out-to-bottom-4 sm:data-[state=closed]:fade-out-0"
    >
      <div data-sheet-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-none pb-24">
        {/* The dish (or its default picture) fills the top; the card below rises over its edge. */}
        <div className="relative aspect-[5/4] w-full bg-[#FEFCF0]">
          <DishImage
            src={item.image}
            kind={item.kind}
            sizes="(max-width: 512px) 100vw, 512px"
            priority
          />
        </div>

        {/* Frosted card: the photo's colours show softly through its top. */}
        <div className="relative -mt-12 rounded-t-[1.75rem] border-t border-white/70 bg-white/80 px-5 pb-6 pt-6 shadow-[0_-12px_32px_-12px_rgba(4,4,3,0.18)] backdrop-blur-xl supports-[backdrop-filter]:bg-white/65">
          <div className="text-center">
            {item.isVeg !== null && (
              <p className="mb-2 inline-flex items-center gap-1.5 text-[0.8125rem] font-medium text-stone-600">
                <VegMark isVeg={item.isVeg} decorative />
                {item.isVeg ? "Vegetarian" : "Non-vegetarian"}
              </p>
            )}

            <Dialog.Title className="text-2xl font-extrabold leading-tight tracking-[-0.02em] text-text text-balance">
              {item.name}
            </Dialog.Title>

            {item.description && (
              <Dialog.Description className="mx-auto mt-2 max-w-sm text-[0.9375rem] leading-relaxed text-stone-600 text-pretty">
                {item.description}
              </Dialog.Description>
            )}

            {sizeCount <= 1 && (
              <p className="mt-3 text-xl font-bold tabular-nums text-copper-800">
                {formatPrice(from)}
              </p>
            )}
          </div>

          {canAdd && canToGo && (
            // Right under the price, where the choice is made: one switch read as "eat here" or "takeaway". The dish goes to
            // the kitchen as it is, only marked.
            <label
              className={cn(
                "mt-5 flex min-h-12 cursor-pointer items-center gap-3 rounded-2xl px-4 py-3 ring-1 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-copper-700",
                toGo ? "bg-copper-50 ring-copper-500" : "bg-white/80 ring-stone-200",
              )}
            >
              <input type="checkbox" checked={toGo} onChange={(e) => setToGo(e.target.checked)} className="sr-only" />
              <span
                aria-hidden
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-md ring-2",
                  toGo ? "bg-copper-700 ring-copper-700" : "ring-stone-300",
                )}
              >
                {toGo && <Check className="size-3 text-white" strokeWidth={3} />}
              </span>
              <ShoppingBag aria-hidden className="size-4 shrink-0 text-copper-800" />
              <span className="flex-1 text-[0.9375rem] text-text">
                <span className="font-bold">Takeaway</span>
                <span className="block text-[0.8125rem] text-stone-500">Packed for you to take with you. Packaging may be added to the bill.</span>
              </span>
            </label>
          )}

          {sizeCount > 1 && (
            <fieldset className="mt-6">
              <legend className="text-[0.9375rem] font-bold text-text">Size</legend>
              <div className="mt-2.5 space-y-2">
                {item.sizes.map((option) => {
                  const price = sizePrice(item, option);
                  const picked = option === size;
                  return (
                    <label
                      key={option}
                      className={cn(
                        "flex min-h-12 cursor-pointer items-center gap-3 rounded-2xl px-4 py-3 ring-1 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-copper-700",
                        picked ? "bg-copper-50 ring-copper-500" : "bg-white/80 ring-stone-200",
                      )}
                    >
                      <input
                        type="radio"
                        name={`size-${item.id}`}
                        value={option}
                        checked={picked}
                        onChange={() => setSize(option)}
                        className="sr-only"
                      />
                      <span
                        aria-hidden
                        className={cn(
                          "flex size-5 shrink-0 items-center justify-center rounded-full ring-2",
                          picked ? "bg-copper-700 ring-copper-700" : "ring-stone-300",
                        )}
                      >
                        {picked && <Check className="size-3 text-white" strokeWidth={3} />}
                      </span>
                      <span className="flex-1 text-[0.9375rem] text-text">{option}</span>
                      <span className="text-[0.9375rem] font-bold tabular-nums text-copper-800">
                        {price !== undefined ? formatPrice(price) : "-"}
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}

          {canAdd && (
            <div className="mt-6 flex items-center justify-between gap-4">
              <span id={`qty-${item.id}`} className="text-[0.9375rem] font-bold text-text">
                Quantity
              </span>
              <Stepper
                name={item.name}
                qty={qty}
                min={1}
                onChange={setQty}
                size="lg"
                className="h-11 bg-copper-50 px-0.5 shadow-none ring-0"
              />
            </div>
          )}

          {canAdd && (
            <div className="mt-6">
              <label htmlFor={noteId} className="text-[0.9375rem] font-bold text-text">
                Special request{" "}
                <span className="font-medium text-stone-500">(optional)</span>
              </label>
              <textarea
                id={noteId}
                rows={2}
                maxLength={MAX_NOTE}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={
                  item.kind === "drink" ? "E.g. no ice, less sugar" : "E.g. less spicy, no onion"
                }
                className="mt-2.5 block w-full resize-none rounded-2xl border border-stone-200 bg-white/80 px-4 py-3 text-base leading-snug text-text placeholder:text-stone-400 transition-colors focus:border-copper-700 focus:outline-none"
              />
              {note.length > MAX_NOTE - 40 && (
                <p className="mt-1 text-right text-xs tabular-nums text-stone-500">
                  {note.length}/{MAX_NOTE}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* One floating pill over a soft fade, like the order bar: no panel, no rule. */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-white via-white/90 to-transparent px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-8">
        {viewOnly && available ? null : available ? (
          <button
            type="button"
            onClick={() => onAdd(size, qty, cleanNote(note), canToGo && toGo)}
            className="pointer-events-auto flex h-[3.25rem] w-full items-center justify-between gap-3 rounded-full bg-copper-700 px-6 text-white shadow-[0_6px_20px_-6px_rgba(94,59,30,0.55)] transition-[background-color,transform] hover:bg-copper-800 active:scale-[0.985] active:bg-copper-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
          >
            <span className="flex items-center gap-2 text-[0.9375rem]">
              <span className="font-bold">{ordering ? "Add to order" : "Add to picks"}</span>
              {qty > 1 && (
                <>
                  <span aria-hidden className="size-1 rounded-full bg-white/80" />
                  <span className="font-medium tabular-nums opacity-90">{qty} items</span>
                </>
              )}
            </span>
            <span className="text-base font-bold tabular-nums">{formatPrice(unit * qty)}</span>
          </button>
        ) : (
          <p className="pointer-events-auto flex h-[3.25rem] items-center justify-center rounded-full bg-copper-50 text-[0.9375rem] font-semibold text-copper-800 ring-1 ring-inset ring-copper-200">
            Sold out right now
          </p>
        )}
      </div>

      {/* Pull-down handle, on the photo. */}
      <span
        aria-hidden
        className={cn(
          sheetHandleClass,
          "pointer-events-none absolute inset-x-0 top-2 bg-white/85 shadow-[0_1px_4px_rgba(4,4,3,0.3)]",
        )}
      />

      <Dialog.Close
        aria-label="Close"
        className="absolute right-3 top-3 flex size-11 items-center justify-center rounded-full bg-white/90 text-stone-800 shadow-[0_2px_8px_rgba(4,4,3,0.15)] backdrop-blur transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
      >
        <X className="size-5" aria-hidden />
      </Dialog.Close>
    </Dialog.Content>
  );
}
