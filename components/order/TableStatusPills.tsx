import type { OrderItemDetail } from "@/lib/types/order";
import { statusPills } from "@/lib/utils/table-status";
import { cn } from "@/lib/utils";

const TONE = {
  pending: { pill: "bg-gray-100 text-gray-600", dot: "bg-gray-400" },
  preparing: { pill: "bg-amber-100 text-amber-800", dot: "bg-amber-500" },
  ready: { pill: "bg-green-100 text-green-800", dot: "bg-green-600" },
  served: { pill: "bg-gray-100 text-gray-600", dot: "bg-gray-400" },
} as const;

// What needs doing at this table, in a line of coloured pills ("2 ready to serve", "1 preparing", ...).
export default function TableStatusPills({ items, className }: { items: OrderItemDetail[]; className?: string }) {
  const pills = statusPills(items);
  if (pills.length === 0) return null;
  return (
    <div className={cn("flex flex-wrap gap-1.5", className)}>
      {pills.map((p) => (
        <span
          key={p.key}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold",
            TONE[p.tone].pill,
            p.attention && "ring-2 ring-green-600 ring-offset-1",
          )}
        >
          <span className={cn("h-2 w-2 rounded-full", TONE[p.tone].dot)} />
          {p.text}
        </span>
      ))}
    </div>
  );
}
