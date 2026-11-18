// components/customer-menu/MenuItemRow.tsx
// One dish in the List view: name, description and price on the left, the photo on the right with
// the + on its corner. A dish without a photo shows the default dish picture there.
"use client";

import { cn } from "@/lib/utils";
import {
  DishImage,
  DishProps,
  PopularTag,
  PriceText,
  SoldOutOverlay,
  dishControl,
  soldOutFade,
} from "./DishCard";
import VegMark from "./VegMark";

export default function MenuItemRow(props: DishProps) {
  const { item, onSelect, prioritizeImage = false } = props;
  const available = item.isAvailable ?? true;
  const sizeCount = item.sizes.length;

  return (
    <div className="flex gap-4 py-5">
      <button
        type="button"
        onClick={() => onSelect(item)}
        disabled={!available}
        aria-haspopup="dialog"
        className={cn(
          "min-w-0 flex-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 disabled:cursor-default",
          !available && soldOutFade,
        )}
      >
        {available && item.isPopular && <PopularTag className="mb-1.5" />}
        <span className="flex items-start gap-2">
          {item.isVeg !== null && <VegMark isVeg={item.isVeg} className="mt-[0.1875rem]" />}
          <h3
            className={cn(
              "text-base font-semibold leading-snug text-pretty",
              available ? "text-text" : "text-copper-900",
            )}
          >
            {item.name}
          </h3>
        </span>
        {item.description && (
          <p
            className={cn(
              "mt-1 line-clamp-2 text-sm leading-relaxed",
              available ? "text-stone-600" : "text-copper-900",
            )}
          >
            {item.description}
          </p>
        )}
        {/* Price last: name, what's in it, then what it costs, next to the + button. */}
        <span className="mt-2 flex items-baseline gap-2">
          <PriceText item={item} available={available} />
          {available && sizeCount > 1 && (
            <span className="text-[0.8125rem] text-stone-500">{sizeCount} sizes</span>
          )}
          {!available && <span className="sr-only">Sold out</span>}
        </span>
      </button>

      <div className="relative size-[6.5rem] shrink-0 self-start">
          <button
            type="button"
            tabIndex={-1}
            aria-hidden
            onClick={() => available && onSelect(item)}
            className={cn(
              "relative block size-full overflow-hidden rounded-xl bg-stone-100",
              !available && "cursor-default bg-copper-50",
            )}
          >
            <DishImage
              src={item.image}
              kind={item.kind}
              sizes="104px"
              priority={prioritizeImage}
              dim={!available}
            />
          </button>
          {available ? dishControl(props, "absolute -bottom-2 right-1.5") : <SoldOutOverlay />}
        </div>
    </div>
  );
}
