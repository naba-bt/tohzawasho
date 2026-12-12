import { ShoppingBag } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * "Takeaway": this dish is packed for the guest to take away. A shape and a word, so it is not told by colour alone. `loud`
 * is for the kitchen and bar screens, read at a glance from across the pass.
 */
export default function ToGoBadge({ loud = false, count, className }: { loud?: boolean; count?: number; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 font-semibold text-copper-900",
        // On the kitchen and bar screens: one small outlined tag in the brand copper, readable but not the loudest thing on the card.
        loud ? "rounded-md border border-copper-300 bg-copper-50 px-2 py-0.5 text-[0.9375rem]" : "rounded-full bg-copper-100 px-2 py-0.5 text-xs",
        className,
      )}
    >
      <ShoppingBag className={loud ? "size-4" : "size-3"} aria-hidden />
      {count ? `${count} takeaway` : "Takeaway"}
    </span>
  );
}
