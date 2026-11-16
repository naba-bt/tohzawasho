// components/customer-menu/VegMark.tsx
// The standard veg / non-veg food mark (outlined square with a filled dot).
import { cn } from "@/lib/utils";

interface VegMarkProps {
  isVeg: boolean;
  className?: string;
  /** Decorative when a text label sits next to it. */
  decorative?: boolean;
}

export default function VegMark({ isVeg, className, decorative }: VegMarkProps) {
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : isVeg ? "Vegetarian" : "Non-vegetarian"}
      className={cn(
        "inline-flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border-[1.5px] bg-white",
        isVeg ? "border-green-700" : "border-red-700",
        className,
      )}
    >
      <span
        className={cn(
          "size-1.5 rounded-full",
          isVeg ? "bg-green-700" : "bg-red-700",
        )}
      />
    </span>
  );
}
