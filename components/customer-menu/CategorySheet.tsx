// components/customer-menu/CategorySheet.tsx
// Every category at once, grouped under Food and Drinks, so a long menu is one tap from anywhere.
"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Check, X } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { DishImage } from "./DishCard";
import KindIcon from "./KindIcon";
import { sheetHandleClass, useDragToClose } from "./useDragToClose";

export interface CategoryEntry {
  id: string;
  name: string;
  kind: "food" | "drink";
  count: number;
  /** A dish photo to show on the card (the default dish picture when there is none). */
  image: string;
}

export default function CategorySheet({
  open,
  onOpenChange,
  categories,
  activeId,
  initialKind,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  categories: CategoryEntry[];
  activeId: string;
  /** The tab to open on: the part of the menu the guest is browsing. */
  initialKind: "food" | "drink";
  onPick: (id: string) => void;
}) {
  const food = categories.filter((c) => c.kind === "food");
  const drinks = categories.filter((c) => c.kind === "drink");
  // Food and drinks get a tab each, so a long food list never buries the drinks.
  const hasBoth = food.length > 0 && drinks.length > 0;
  const [kind, setKind] = useState(initialKind);
  // Each opening starts on the tab the guest is browsing (state adjusted during render).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setKind(initialKind);
  }
  const shown = hasBoth ? (kind === "drink" ? drinks : food) : categories;
  const dragRef = useDragToClose(() => onOpenChange(false));

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
        {/* z-[51]: the overlay and the sheet are separate portals (see MenuItemSheet). */}
        <Dialog.Content
          ref={dragRef}
          aria-describedby={undefined}
          className="font-menu fixed inset-x-0 bottom-0 z-[51] mx-auto flex max-h-[85dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white outline-none data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom data-[state=open]:duration-300 data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=closed]:duration-200 sm:inset-0 sm:m-auto sm:h-fit sm:w-[calc(100%-3rem)] sm:rounded-2xl"
        >
          <span aria-hidden className={`${sheetHandleClass} mt-2 shrink-0 bg-stone-300`} />
          <div className="flex items-center justify-between border-b border-stone-100 pb-2 pl-5 pr-2">
            <Dialog.Title className="text-lg font-semibold text-text">
              All categories
            </Dialog.Title>
            <Dialog.Close
              aria-label="Close"
              className="flex size-11 items-center justify-center rounded-full text-stone-600 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
            >
              <X className="size-5" aria-hidden />
            </Dialog.Close>
          </div>

          {hasBoth && (
            <div
              role="tablist"
              aria-label="Menu"
              className="flex gap-6 border-b border-stone-100 px-5"
            >
              {(
                [
                  ["food", "Food", food.length],
                  ["drink", "Drinks", drinks.length],
                ] as const
              ).map(([value, label, n]) => {
                const selected = kind === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setKind(value)}
                    className={cn(
                      "relative -mb-px flex h-12 items-center gap-1.5 border-b-[3px] text-base font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700",
                      selected
                        ? "border-copper-700 text-text"
                        : "border-transparent text-stone-400",
                    )}
                  >
                    <KindIcon kind={value} className="size-4 shrink-0" />
                    {label}
                    <span className="text-xs font-medium tabular-nums text-stone-400">
                      {n}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div data-sheet-scroll className="overflow-y-auto overscroll-none px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
            <section key={hasBoth ? kind : "all"} className="pt-4">
              {/* Cards with a photo of one of the category's dishes: quicker to scan than names. */}
              <ul className="grid grid-cols-2 gap-3">
                {shown.map((c) => {
                  const active = c.id === activeId;
                  return (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => onPick(c.id)}
                        aria-current={active ? "true" : undefined}
                        className={cn(
                          "group relative block aspect-[4/3] w-full overflow-hidden rounded-xl bg-stone-100 text-left ring-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700",
                          active && "ring-2 ring-copper-700",
                        )}
                      >
                        <DishImage
                          src={c.image}
                          kind={c.kind}
                          sizes="(max-width: 512px) 45vw, 230px"
                        />
                        {/* Shade under the name so it reads on any photo. */}
                        <span
                          aria-hidden
                          className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-transparent"
                        />
                        <span className="absolute inset-x-0 bottom-0 p-3">
                          <span className="block text-[0.9375rem] font-bold leading-tight text-white text-balance">
                            {c.name}
                          </span>
                          <span className="mt-0.5 block text-xs font-medium text-white/80">
                            {c.count} {c.count === 1 ? "item" : "items"}
                          </span>
                        </span>
                        {active && (
                          <span className="absolute right-2 top-2 flex size-6 items-center justify-center rounded-full bg-copper-700 text-white">
                            <Check
                              className="size-3.5"
                              strokeWidth={3}
                              aria-hidden
                            />
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
