import { cn } from "@/lib/utils";
import css from "./landing.module.css";

/**
 * The light or dark ground of a section: smooth colour and nothing else. Put it in a `relative isolate` box.
 * The bar at the top of the page reads `data-ground` to know what it is passing over.
 */
export function Ground({ tone, className }: { tone: "day" | "mist" | "night"; className?: string }) {
  return <div aria-hidden data-ground={tone} className={cn("pointer-events-none absolute inset-0 -z-10 overflow-hidden", css[tone], className)} />;
}
