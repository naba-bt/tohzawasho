import type { OrderItemDetail } from "@/lib/types/order";
import { statusPills } from "@/lib/utils/table-status";
import { cn } from "@/lib/utils";

// One soft chip per state, from the status colours in tailwind.config.ts. Preparing is the brand copper.
const TONE = {
  pending: { pill: "bg-status-idle-soft text-status-idle-ink", dot: "bg-status-idle-dot" },
  preparing: { pill: "bg-copper-100 text-copper-900", dot: "bg-primary" },
  ready: { pill: "bg-status-ready-soft text-status-ready-ink", dot: "bg-status-ready-dot" },
  served: { pill: "bg-status-idle-soft text-status-idle-ink", dot: "bg-status-idle-dot" },
  pay: { pill: "bg-status-pay-soft text-status-pay-ink", dot: "bg-status-pay-dot" },
} as const;

// What needs doing at this table, in a line of coloured pills ("2 ready to serve", "1 preparing", ...).
export default function TableStatusPills({
  items,
  className,
  plain = false,
}: {
  items: OrderItemDetail[];
  className?: string;
  /** A quiet line of dots and words, for a card that already has a lot on it. */
  plain?: boolean;
}) {
  const pills = statusPills(items);
  if (pills.length === 0) return null;
  if (plain) {
    return (
      <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground", className)}>
        {pills.map((p) => (
          <span key={p.key} className={cn("inline-flex items-center gap-1.5", p.key === "ready" && "font-semibold text-foreground")}>
            <span className={cn("h-2 w-2 rounded-full", TONE[p.tone].dot)} />
            {p.text}
          </span>
        ))}
      </div>
    );
  }
  return (
    <div className={cn("flex flex-wrap gap-1.5", className)}>
      {pills.map((p) => (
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
      ))}
    </div>
  );
}
