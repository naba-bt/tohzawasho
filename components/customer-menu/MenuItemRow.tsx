// components/customer-menu/MenuItemRow.tsx
// One dish in the customer menu: text on the left, photo on the right when the dish has one.
"use client";

import Image from "next/image";
import { useState } from "react";
import { MenuItem } from "@/lib/types/menu";
import { hasMenuPhoto } from "@/lib/utils/image-url";
import { cn } from "@/lib/utils";
import VegMark from "./VegMark";
import { formatPrice, priceSummary } from "./price";

interface MenuItemRowProps {
  item: MenuItem;
  onSelect: (item: MenuItem) => void;
  prioritizeImage?: boolean;
}

export default function MenuItemRow({
  item,
  onSelect,
  prioritizeImage = false,
}: MenuItemRowProps) {
  const [photoFailed, setPhotoFailed] = useState(false);
  const showPhoto = hasMenuPhoto(item.image) && !photoFailed;
  const available = item.isAvailable ?? true;
  const { from, sizeCount } = priceSummary(item);

  const body = (
    <>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          {item.isVeg !== null && (
            <VegMark isVeg={item.isVeg} className="mt-[0.3rem]" />
          )}
          <h3
            className={cn(
              "text-[0.9375rem] font-semibold leading-snug text-pretty",
              available ? "text-text" : "text-stone-500",
            )}
          >
            {item.name}
          </h3>
        </div>

        {item.description && (
          <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-stone-600">
            {item.description}
          </p>
        )}

        <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-sm">
          {available ? (
            <>
              <span className="text-[0.9375rem] font-semibold tabular-nums text-copper-800">
                {sizeCount > 1 ? `From ${formatPrice(from)}` : formatPrice(from)}
              </span>
              {sizeCount > 1 && (
                <span className="text-stone-500">{sizeCount} sizes</span>
              )}
            </>
          ) : (
            <>
              <span className="rounded-full bg-red-50 px-2.5 py-0.5 text-[0.8125rem] font-semibold text-red-700 ring-1 ring-inset ring-red-200">
                Sold out
              </span>
              <span className="tabular-nums text-stone-500">
                {sizeCount > 1 ? `From ${formatPrice(from)}` : formatPrice(from)}
              </span>
            </>
          )}
        </p>
      </div>

      {showPhoto && (
        <div className="relative size-24 shrink-0 overflow-hidden rounded-xl bg-copper-50">
          <Image
            src={item.image}
            alt=""
            fill
            sizes="96px"
            priority={prioritizeImage}
            onError={() => setPhotoFailed(true)}
            className={cn("object-cover", !available && "grayscale opacity-60")}
          />
        </div>
      )}
    </>
  );

  if (!available) {
    return (
      <div className="flex gap-4 py-4" aria-disabled="true">
        {body}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onSelect(item)}
      aria-haspopup="dialog"
      className="-mx-2 flex w-[calc(100%+1rem)] gap-4 rounded-xl px-2 py-4 text-left transition-colors hover:bg-copper-50/70 active:bg-copper-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
    >
      {body}
    </button>
  );
}
