import { CheckCheck } from "lucide-react";
import type { OrderItemDetail } from "@/lib/types/order";
import { statusPills } from "@/lib/utils/table-status";
import { cn } from "@/lib/utils";
import { billClock } from "@/lib/utils/table-bills";

// One soft chip per state, from the status colours in tailwind.config.ts. Preparing is the brand copper.
const TONE = {
  pending: { pill: "bg-status-idle-soft text-status-idle-ink", dot: "bg-status-idle-dot" },
  preparing: { pill: "bg-copper-100 text-copper-900", dot: "bg-primary" },
  ready: { pill: "bg-status-ready-soft text-status-ready-ink", dot: "bg-status-ready-dot" },
  served: { pill: "bg-status-idle-soft text-status-idle-ink", dot: "bg-status-idle-dot" },
  pay: { pill: "bg-status-pay-soft text-status-pay-ink", dot: "bg-status-pay-dot" },
} as const;

// Spans, not divs: the pills sit inside a table card's button, where a div is not allowed.
// What needs doing at this table, in a line of coloured pills ("2 ready to serve", "1 preparing", ...).
// `since` is when the bill began (its first dish): said at the end of the line as "since 1:24 pm", so two groups'
// bills at one table can be told apart (plan next-party D29). `plain`: a quiet line of dots and words, for a card that
// already has a lot on it.
export default function TableStatusPills({
  items,
  className,
  since,
  plain = false,
  only,
}: {
  items: OrderItemDetail[];
  className?: string;
  since?: string | null;
  plain?: boolean;
  /** Show only these states (the Preparing group shows not started and preparing, nothing else). */
  only?: ReadonlyArray<string>;
}) {
  const pills = statusPills(items).filter((p) => !only || only.includes(p.key));
  const clock = billClock(since);
  if (pills.length === 0) return null;
  if (plain) {
    return (
      <span className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground", className)}>
        {pills.map((p) => (
          <span key={p.key} className={cn("inline-flex items-center gap-1.5", p.key === "ready" && "font-semibold text-foreground")}>
            <span className={cn("h-2 w-2 rounded-full", TONE[p.tone].dot)} />
            {p.text}
          </span>
        ))}
      </span>
    );
  }
  return (
    <span className={cn("flex flex-wrap gap-1.5", className)}>
      {pills.map((p) =>
        // Served is done, not something to act on: quiet text with a tick, not a chip beside the ones that need doing.
        p.key === "served" ? (
          <span key={p.key} className="inline-flex items-center gap-1 whitespace-nowrap px-1 py-0.5 text-xs text-muted-foreground">
            <CheckCheck className="h-3.5 w-3.5" aria-hidden />
            {p.text}
          </span>
        ) : (
          <span
            key={p.key}
            className={cn(
              "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold",
              TONE[p.tone].pill,
            )}
          >
            <span className={cn("h-2 w-2 rounded-full", TONE[p.tone].dot)} />
            {p.text}
          </span>
        ),
      )}
      {clock && <span className="ml-auto self-center text-xs text-muted-foreground">since {clock}</span>}
    </span>
  );
}
