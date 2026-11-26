import { UtensilsCrossed, Wine } from "lucide-react";
import type { MenuCategoryKind } from "@/lib/types/menu-management";
import { cn } from "@/lib/utils";

// The Food or Drinks icon, in a rounded square: on each category card and in the Food/Drinks pickers.
export function CategoryKindIcon({
  kind,
  className,
  label = true,
}: {
  kind: MenuCategoryKind;
  className?: string;
  /** Names the icon for screen readers. Off when the words "Food" or "Drinks" are shown beside it. */
  label?: boolean;
}) {
  const text = kind === "drink" ? "Drinks" : "Food";
  const Icon = kind === "drink" ? Wine : UtensilsCrossed;
  return (
    <span
      {...(label
        ? { role: "img", "aria-label": text, title: text }
        : { "aria-hidden": true })}
      className={cn(
        "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary-ink",
        className,
      )}
    >
      <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
    </span>
  );
}
