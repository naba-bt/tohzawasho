// components/customer-menu/DishCard.tsx
// One dish in the Photos view: the photo with the + on its corner, then the name and price.
// Shared bits for the three views (props, sold-out label, no-photo tile) live here too.
"use client";

import Image from "next/image";
import { TrendingUp } from "lucide-react";
import { useState } from "react";
import { MenuItem } from "@/lib/types/menu";
import { DEFAULT_DRINK_IMAGE, DEFAULT_MENU_IMAGE, hasMenuPhoto } from "@/lib/utils/image-url";
import { cn } from "@/lib/utils";
import AddControl from "./AddControl";
import VegMark from "./VegMark";
import { formatPrice, priceSummary } from "./price";

export interface DishProps {
  item: MenuItem;
  qty: number;
  /** False where the restaurant has no ordering from phones: the menu is only to look at, so no + or counter. */
  canOrder: boolean;
  onSelect: (item: MenuItem) => void;
  onAdd: (item: MenuItem) => void;
  onChange: (item: MenuItem, qty: number) => void;
  /** Passed on to the counter: "Your quantity" on the table's shared list. */
  quantityLabel?: string;
  prioritizeImage?: boolean;
}

export function SoldOutLabel({ className }: { className?: string }) {
  return (
    <span className={cn("text-[0.8125rem] font-medium text-stone-500", className)}>Sold out</span>
  );
}

/** Laid over a sold-out dish's (faded, copper-washed) picture; full strength so it reads clearly. */
export function SoldOutOverlay() {
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <span className="rounded-md bg-copper-700 px-2.5 py-1 text-[0.6875rem] font-bold uppercase tracking-[0.1em] text-white shadow-[0_2px_8px_rgba(94,59,30,0.35)]">
        Sold out
      </span>
    </span>
  );
}

/** Marks one of the restaurant's most ordered dishes. `onPhoto` sits on a picture. */
export function PopularTag({ onPhoto = false, className }: { onPhoto?: boolean; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.6875rem] font-semibold leading-4 text-copper-800",
        onPhoto ? "bg-white/95 shadow-[0_1px_4px_rgba(4,4,3,0.18)]" : "bg-copper-50",
        className,
      )}
    >
      <TrendingUp className="size-3" strokeWidth={2.5} aria-hidden />
      Popular
    </span>
  );
}

/** Faded text for a sold-out dish (the overlay on the picture says why). */
export const soldOutFade = "opacity-40";

/**
 * A dish's photo over the restaurant app's default dish picture. The default shows while the photo
 * loads, and stays when the dish has no photo or the photo cannot be loaded, so a frame is never
 * blank. Fills its (relative, sized) parent.
 */
export function DishImage({
  src,
  sizes,
  priority = false,
  dim = false,
  kind = "food",
}: {
  src: string;
  sizes: string;
  priority?: boolean;
  /** Which default picture to fall back on: a bowl for food, a glass for drinks. */
  kind?: "food" | "drink";
  /** Greyed out (sold out). */
  dim?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const showPhoto = hasMenuPhoto(src) && !failed;
  // Sold out: the picture fades into a copper wash instead of going grey.
  const faded = "opacity-50 saturate-50";
  const look = cn("object-cover", dim && faded);
  return (
    <>
      {/* Whole picture on its own cream, never cropped, whatever the frame's shape. */}
      <Image
        src={kind === "drink" ? DEFAULT_DRINK_IMAGE : DEFAULT_MENU_IMAGE}
        alt=""
        fill
        sizes={sizes}
        className={cn("bg-[#FEFCF0] object-contain p-[8%]", dim && faded)}
      />
      {showPhoto && (
        <Image
          src={src}
          alt=""
          fill
          sizes={sizes}
          priority={priority}
          onError={() => setFailed(true)}
          className={look}
        />
      )}
      {dim && <span aria-hidden className="absolute inset-0 bg-copper-200/45" />}
    </>
  );
}

export function PriceText({ item, available }: { item: MenuItem; available: boolean }) {
  const { from, sizeCount } = priceSummary(item);
  return (
    // Bold, so the price is found at a glance; "from" stays light so the number leads.
    <span
      className={cn(
        "text-base font-bold tabular-nums",
        available ? "text-text" : "text-copper-900",
      )}
    >
      {sizeCount > 1 && <span className="mr-1 text-[0.8125rem] font-medium text-stone-500">from</span>}
      {formatPrice(from)}
    </span>
  );
}

export function dishControl(
  { item, qty, canOrder, onSelect, onAdd, onChange, quantityLabel }: DishProps,
  className?: string,
) {
  if (!canOrder || item.isAvailable === false) return null;
  return (
    <AddControl
      name={item.name}
      qty={qty}
      needsChoice={item.sizes.length > 1}
      onAdd={() => onAdd(item)}
      onChoose={() => onSelect(item)}
      onChange={(next) => onChange(item, next)}
      className={className}
      quantityLabel={quantityLabel}
    />
  );
}

export default function DishCard(props: DishProps) {
  const { item, onSelect, prioritizeImage = false } = props;
  const available = item.isAvailable ?? true;

  return (
    <article className="flex flex-col">
      <div className="relative">
        {/* The photo repeats the name button below for pointer users; keyboards skip it. */}
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          onClick={() => available && onSelect(item)}
          className={cn(
            "relative block aspect-[4/3] w-full overflow-hidden rounded-xl bg-stone-100",
            !available && "cursor-default bg-copper-50",
          )}
        >
          <DishImage
            src={item.image}
            kind={item.kind}
            sizes="(max-width: 640px) 50vw, 300px"
            priority={prioritizeImage}
            dim={!available}
          />
        </button>
        {available && item.isPopular && <PopularTag onPhoto className="absolute left-2 top-2" />}
        {available ? dishControl(props, "absolute bottom-2 right-2") : <SoldOutOverlay />}
      </div>

      <button
        type="button"
        onClick={() => onSelect(item)}
        disabled={!available}
        aria-haspopup="dialog"
        className={cn(
          "mt-2 flex flex-col rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 disabled:cursor-default",
          !available && soldOutFade,
        )}
      >
        <span className="flex items-start gap-1.5">
          {item.isVeg !== null && <VegMark isVeg={item.isVeg} className="mt-[0.125rem]" />}
          <h3
            className={cn(
              "line-clamp-2 text-[0.9375rem] font-semibold leading-snug",
              available ? "text-text" : "text-copper-900",
            )}
          >
            {item.name}
          </h3>
        </span>
        <span className="mt-0.5 flex items-baseline gap-2">
          <PriceText item={item} available={available} />
          {!available && <span className="sr-only">Sold out</span>}
        </span>
      </button>
    </article>
  );
}
