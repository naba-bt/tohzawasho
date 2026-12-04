import type { OrderItemDetail } from "@/lib/types/order";
import { statusPills } from "@/lib/utils/table-status";
import { cn } from "@/lib/utils";
import { billClock } from "@/lib/utils/table-bills";

const TONE = {
  pending: { pill: "bg-gray-100 text-gray-600", dot: "bg-gray-400" },
  preparing: { pill: "bg-copper-100 text-copper-900", dot: "bg-primary" },
  ready: { pill: "bg-copper-900 text-white", dot: "bg-white" },
  served: { pill: "bg-gray-100 text-gray-600", dot: "bg-gray-400" },
} as const;

// What needs doing at this table, in a line of coloured pills ("2 ready to serve", "1 preparing", ...).
// `since` is when the bill began (its first dish): said at the end of the line as "since 1:24 pm", so two groups'
// bills at one table can be told apart (plan next-party D29).
export default function TableStatusPills({ items, className, since }: { items: OrderItemDetail[]; className?: string; since?: string | null }) {
  const pills = statusPills(items);
  const clock = billClock(since);
  if (pills.length === 0) return null;
  return (
    <div className={cn("flex flex-wrap gap-1.5", className)}>
      {pills.map((p) => (
        <span
          key={p.key}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold",
            TONE[p.tone].pill,
            p.attention && "ring-2 ring-copper-900 ring-offset-1",
          )}
        >
          <span className={cn("h-2 w-2 rounded-full", TONE[p.tone].dot)} />
          {p.text}
        </span>
      ))}
      {clock && <span className="ml-auto self-center text-xs text-muted-foreground">since {clock}</span>}
    </div>
  );
}
