// components/customer-menu/DishLine.tsx
// One dish in the Text view: like a printed menu, name and price on one line with a short
// description under it. No photos, so the most dishes fit on the screen.
"use client";

import { cn } from "@/lib/utils";
import { DishProps, PopularTag, PriceText, dishControl, soldOutFade } from "./DishCard";
import VegMark from "./VegMark";

export default function DishLine(props: DishProps) {
  const { item, onSelect } = props;
  const available = item.isAvailable ?? true;

  return (
    <div className="flex items-center gap-3 py-3.5">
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
        <span className="flex items-baseline gap-2">
          {item.isVeg !== null && (
            <VegMark isVeg={item.isVeg} className="mt-[0.125rem] self-start" />
          )}
          <h3
            className={cn(
              "min-w-0 flex-1 truncate text-[0.9375rem] font-semibold",
              available ? "text-text" : "text-copper-900",
            )}
          >
            {item.name}
          </h3>
          <span className="shrink-0">
            <PriceText item={item} available={available} />
          </span>
        </span>
        {(item.description || (available && item.isPopular)) && (
          <span
            className={cn(
              "mt-0.5 flex min-w-0 items-center gap-2 text-[0.8125rem]",
              item.isVeg !== null && "pl-6",
              available ? "text-stone-500" : "text-copper-900",
            )}
          >
            {available && item.isPopular && <PopularTag />}
            {item.description && <span className="truncate">{item.description}</span>}
          </span>
        )}
      </button>
      {/* View-only menu: no + column, so the names and prices use the full width. */}
      {(props.canOrder || !available) && (
        <div className="flex min-w-9 shrink-0 justify-end">
          {available ? (
            dishControl(props)
          ) : (
            // No picture in this view, so the label stands where the + would be.
            <span className="rounded-md bg-copper-700 px-2 py-1 text-[0.625rem] font-bold uppercase tracking-[0.1em] text-white">
              Sold out
            </span>
          )}
        </div>
      )}
    </div>
  );
}
