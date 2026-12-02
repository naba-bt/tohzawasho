import { Clock, Package2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ItemCombinationAnalytics, PeakHoursAnalytics } from "@/lib/types/order";
import { formatCurrency, formatHour12 } from "./format";

export function BusiestHoursCard({ hours, isToday }: { hours: PeakHoursAnalytics[]; isToday: boolean }) {
  // Sort a copy: the data belongs to state and must not be reordered in place.
  const top = [...hours]
    .filter((h) => h.order_count > 0)
    .sort((a, b) => b.order_count - a.order_count || a.hour - b.hour)
    .slice(0, 5);
  const maxOrders = top[0]?.order_count ?? 1;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
          <Clock className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
          Busiest hours
        </CardTitle>
        <p className="text-sm text-muted-foreground">When orders are placed. Practice and empty bills are left out.</p>
      </CardHeader>
      <CardContent>
        {top.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">
            {isToday
              ? "No orders yet today. The busiest hours appear here as tables order."
              : "No orders in this period."}
          </p>
        ) : (
          <ul className="space-y-3">
            {top.map((hour) => (
              <li key={hour.hour} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-medium">
                    {formatHour12(hour.hour)} to {formatHour12(hour.hour + 1)}
                  </span>
                  <span className="text-muted-foreground">
                    {hour.order_count} order{hour.order_count === 1 ? "" : "s"}
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                  <div
                    className="h-full rounded-full bg-primary transition-all"
                    style={{ width: `${(hour.order_count / maxOrders) * 100}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function CombinationsCard({ combinations }: { combinations: ItemCombinationAnalytics[] }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
          <Package2 className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
          Popular combinations
        </CardTitle>
      </CardHeader>
      <CardContent>
        {combinations.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">
            No combinations yet. Dishes that guests often order together appear here.
          </p>
        ) : (
          <ul className="divide-y">
            {combinations.map((combo) => (
              <li key={`${combo.item1_id}-${combo.item2_id}`} className="space-y-1 py-3 first:pt-0 last:pb-0">
                <p className="break-words text-sm font-medium">
                  {combo.item1_name} + {combo.item2_name}
                </p>
                <p className="flex flex-wrap gap-x-4 text-sm text-muted-foreground">
                  <span>{combo.combination_count} times ordered</span>
                  <span>{combo.percentage.toFixed(1)}% of orders</span>
                  <span>{formatCurrency(combo.total_revenue)}</span>
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
