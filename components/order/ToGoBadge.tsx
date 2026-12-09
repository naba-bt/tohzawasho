import { ShoppingBag } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * "Takeaway": this dish is packed for the guest to take away. A shape and a word, so it is not told by colour alone. `loud`
 * is for the kitchen and bar screens, read at a glance from across the pass.
 */
export default function ToGoBadge({ loud = false, className }: { loud?: boolean; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full bg-copper-100 font-semibold text-copper-900",
        loud ? "px-2.5 py-1 text-sm font-bold uppercase tracking-wide" : "px-2 py-0.5 text-xs",
        className,
      )}
    >
      <ShoppingBag className={loud ? "size-4" : "size-3"} aria-hidden />
      Takeaway
    </span>
  );
}
