// components/customer-menu/KindIcon.tsx
// The icon for Food and the one for Drinks, so the menu's two Food / Drinks controls (the switch under the header and
// the tabs in the category sheet) always show the same pictures. Decorative: the words beside it are the label.
import { CupSoda, Utensils } from "lucide-react";

export default function KindIcon({ kind, className }: { kind: "food" | "drink"; className?: string }) {
  const Icon = kind === "food" ? Utensils : CupSoda;
  return <Icon className={className} aria-hidden strokeWidth={2} />;
}
