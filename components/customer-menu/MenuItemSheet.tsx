// components/customer-menu/MenuItemSheet.tsx
// Dish details as a bottom sheet. Radix Dialog gives Escape to close, focus trap,
// background scroll lock and the dialog role.
"use client";

import * as Dialog from "@radix-ui/react-dialog";
import Image from "next/image";
import { X } from "lucide-react";
import { useState, type RefObject } from "react";
import { MenuItem } from "@/lib/types/menu";
import { hasMenuPhoto } from "@/lib/utils/image-url";
import VegMark from "./VegMark";
import { formatPrice, priceSummary, sizePrice } from "./price";

interface MenuItemSheetProps {
  item: MenuItem | null;
  onClose: () => void;
  /** Holds the element to refocus on close (the dish row that opened the sheet). */
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export default function MenuItemSheet({
  item,
  onClose,
  returnFocusRef,
}: MenuItemSheetProps) {
  return (
    <Dialog.Root open={item !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
        {item && (
          <SheetBody
            key={item.id}
            item={item}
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
  onCloseAutoFocus,
}: {
  item: MenuItem;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [photoFailed, setPhotoFailed] = useState(false);
  const showPhoto = hasMenuPhoto(item.image) && !photoFailed;
  const { from, sizeCount } = priceSummary(item);

  return (
    <Dialog.Content
      onCloseAutoFocus={onCloseAutoFocus}
      /* Without a description, opt out of aria-describedby (Radix warns otherwise). */
      {...(item.description ? {} : { "aria-describedby": undefined })}
      className="font-poppins fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-white shadow-[0_-8px_32px_rgba(4,4,3,0.18)] outline-none data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom data-[state=open]:duration-300 data-[state=open]:ease-out data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=closed]:duration-200"
    >
      <div className="overflow-y-auto overscroll-contain pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        {showPhoto ? (
          <div className="relative aspect-[4/3] w-full bg-copper-50">
            <Image
              src={item.image}
              alt={item.name}
              fill
              sizes="(max-width: 512px) 100vw, 512px"
              onError={() => setPhotoFailed(true)}
              className="object-cover"
            />
          </div>
        ) : (
          <div aria-hidden className="flex justify-center pt-3">
            <span className="h-1 w-10 rounded-full bg-stone-300" />
          </div>
        )}

        <div className="px-5 pt-5">
          {item.isVeg !== null && (
            <p className="mb-2 flex items-center gap-2 text-sm text-stone-600">
              <VegMark isVeg={item.isVeg} decorative />
              {item.isVeg ? "Vegetarian" : "Non-vegetarian"}
            </p>
          )}

          <Dialog.Title className="pr-12 text-xl font-semibold leading-tight text-text text-balance">
            {item.name}
          </Dialog.Title>

          {item.description && (
            <Dialog.Description className="mt-2 text-[0.9375rem] leading-relaxed text-stone-700">
              {item.description}
            </Dialog.Description>
          )}

          {sizeCount > 1 ? (
            <div className="mt-5">
              <h3 className="text-sm font-semibold text-stone-500">Sizes</h3>
              <dl className="mt-1 divide-y divide-stone-200">
                {item.sizes.map((size) => {
                  const price = sizePrice(item, size);
                  return (
                    <div key={size} className="flex items-baseline justify-between py-3">
                      <dt className="text-[0.9375rem] text-text">{size}</dt>
                      <dd className="text-[0.9375rem] font-semibold tabular-nums text-copper-800">
                        {price !== undefined ? formatPrice(price) : "-"}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          ) : (
            <p className="mt-4 text-xl font-semibold tabular-nums text-copper-800">
              {formatPrice(from)}
            </p>
          )}
        </div>
      </div>

      <Dialog.Close
        aria-label="Close"
        className="absolute right-3 top-3 flex size-11 items-center justify-center rounded-full bg-white/95 text-stone-800 shadow-[0_2px_8px_rgba(4,4,3,0.15)] transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
      >
        <X className="size-5" aria-hidden />
      </Dialog.Close>
    </Dialog.Content>
  );
}
