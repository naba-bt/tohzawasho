// components/billing/StatePill.tsx
// The small labels of the Billing pages, and the mark in front of a restaurant's name. A label always has its word; the colour
// only helps to find it in a list.
import type { ReactNode } from "react";
import type { SubscriptionState } from "@/lib/plans/state";
import { STATE_NAMES } from "@/lib/plans/words";
import { cn } from "@/lib/utils";

/** The same colour for a state wherever it is shown. Side by side in a bar they also differ for a colour-blind reader. */
export const STATE_DOTS: Record<SubscriptionState, string> = {
  trial: "bg-primary",
  active: "bg-status-ready-dot",
  due_soon: "bg-[#D9A02B]",
  grace: "bg-status-late-dot",
  expired: "bg-serve",
};

const STATE_COLOURS: Record<SubscriptionState, string> = {
  trial: "bg-copper-100 text-copper-900",
  active: "bg-status-ready-soft text-status-ready-ink",
  due_soon: "bg-status-pay-soft text-status-pay-ink",
  grace: "bg-status-late-soft text-status-late-ink",
  expired: "bg-serve text-white",
};

export function Pill({ className, dot, children }: { className: string; dot?: string; children: ReactNode }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold", className)}>
      {dot && <span aria-hidden className={cn("size-1.5 rounded-full", dot)} />}
      {children}
    </span>
  );
}

export const QUIET_PILL = "bg-status-idle-soft text-status-idle-ink";

/** `word` in place of the state's own name, in the same colour. */
export function StatePill({ state, word = STATE_NAMES[state] }: { state: SubscriptionState; word?: string }) {
  return (
    <Pill className={STATE_COLOURS[state]} dot={state === "expired" ? "bg-white" : STATE_DOTS[state]}>
      {word}
    </Pill>
  );
}

/** The first letters of a restaurant's name, "MH" for Momo House. */
export function RestaurantMark({ name, className }: { name: string; className?: string }) {
  const letters = name.trim().split(/\s+/).slice(0, 2).map((word) => [...word][0] ?? "").join("").toUpperCase();
  return (
    <span aria-hidden className={cn("grid size-10 shrink-0 place-items-center rounded-xl bg-copper-100 font-heading text-sm font-semibold text-copper-900", className)}>
      {letters}
    </span>
  );
}
