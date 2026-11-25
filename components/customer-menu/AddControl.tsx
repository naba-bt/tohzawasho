// components/customer-menu/AddControl.tsx
// The + on a dish, which becomes a quantity counter once the dish is in the order.
// A dish with several sizes always opens its card instead, so the size is chosen there.
"use client";

import { Minus, Plus, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { MAX_QTY } from "./useOrderList";

const ring =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-1";

interface AddControlProps {
  name: string;
  qty: number;
  /** True when the dish has more than one size (the + opens the dish card). */
  needsChoice: boolean;
  onAdd: () => void;
  onChoose: () => void;
  onChange: (qty: number) => void;
  className?: string;
  /** What the number is the quantity of (default "Quantity"): on the table's shared list it is the guest's own, "Your quantity". */
  quantityLabel?: string;
}

export default function AddControl({
  name,
  qty,
  needsChoice,
  onAdd,
  onChoose,
  onChange,
  className,
  quantityLabel,
}: AddControlProps) {
  if (needsChoice || qty === 0) {
    return (
      <button
        type="button"
        onClick={needsChoice ? onChoose : onAdd}
        aria-label={needsChoice ? `Choose a size of ${name}` : `Add ${name}`}
        aria-haspopup={needsChoice ? "dialog" : undefined}
        className={cn(
          // 36px visible, 44px to the finger (the ::before reaches past the edge).
          "relative flex size-9 items-center justify-center rounded-full bg-white text-copper-700 shadow-[0_1px_4px_rgba(4,4,3,0.16)] ring-1 ring-black/[0.06] transition-transform duration-100 before:absolute before:-inset-1 before:content-[''] hover:text-copper-800 active:scale-90",
          ring,
          className,
        )}
      >
        <Plus className="size-5" strokeWidth={2.25} aria-hidden />
        {qty > 0 && (
          <span
            title={quantityLabel}
            aria-label={quantityLabel ? `${quantityLabel}: ${qty}` : undefined}
            className="absolute -right-1.5 -top-1.5 flex h-[1.125rem] min-w-[1.125rem] items-center justify-center rounded-full bg-copper-700 px-1 text-[0.6875rem] font-semibold tabular-nums text-white">
            {qty}
          </span>
        )}
      </button>
    );
  }

  return <Stepper name={name} qty={qty} onChange={onChange} className={className} label={quantityLabel} />;
}

export function Stepper({
  name,
  qty,
  onChange,
  className,
  size = "md",
  min = 0,
  label = "Quantity",
}: {
  /** "Quantity" or, on the table's shared list, "Your quantity" (the number is the guest's own lines). */
  label?: string;
  name: string;
  qty: number;
  onChange: (qty: number) => void;
  className?: string;
  size?: "md" | "lg";
  /** 0 in the menu (going below 1 removes the dish), 1 in the dish card. */
  min?: number;
}) {
  const removes = min === 0 && qty === 1;
  const lg = size === "lg";
  const button = cn(
    "relative flex shrink-0 items-center justify-center rounded-full text-copper-700 transition-colors before:absolute before:-inset-1 before:content-[''] hover:text-copper-800 disabled:text-stone-300",
    lg ? "size-11" : "size-9",
    ring,
  );
  return (
    <div
      role="group"
      aria-label={`${label} of ${name}`}
      title={label}
      className={cn(
        "flex items-center rounded-full bg-white shadow-[0_1px_4px_rgba(4,4,3,0.16)] ring-1 ring-black/[0.06]",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => onChange(qty - 1)}
        disabled={qty <= min}
        aria-label={removes ? `Remove ${name}` : `One less ${name}`}
        className={button}
      >
        {removes ? (
          <Trash2 className="size-4" aria-hidden />
        ) : (
          <Minus className="size-[1.125rem]" strokeWidth={2.25} aria-hidden />
        )}
      </button>
      <span
        aria-live="polite"
        className={cn(
          "min-w-5 text-center font-semibold tabular-nums text-text",
          lg ? "text-base" : "text-sm",
        )}
      >
        {qty}
      </span>
      <button
        type="button"
        onClick={() => onChange(qty + 1)}
        disabled={qty >= MAX_QTY}
        aria-label={`One more ${name}`}
        className={button}
      >
        <Plus className="size-[1.125rem]" strokeWidth={2.25} aria-hidden />
      </button>
    </div>
  );
}
