import { ChevronDown, TrendingDown, TrendingUp } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DISH_RANKING_SIZE } from "@/lib/analytics/dish-ranking";
import type { MenuItemAnalytics } from "@/lib/types/order";
import { formatCurrency } from "./format";

function Empty({ children }: { children: string }) {
  return <p className="py-2 text-sm text-muted-foreground">{children}</p>;
}

// A ranked row: position, dish, quantity sold and what it earned.
function RankedList({ dishes, tone = "best" }: { dishes: MenuItemAnalytics[]; tone?: "best" | "low" }) {
  const most = Math.max(...dishes.map((d) => d.total_quantity_sold), 1);
  return (
    <ol className="divide-y">
      {dishes.map((dish, index) => (
        <li key={dish.menu_item_id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
          <span className="w-5 shrink-0 pt-0.5 text-sm tabular-nums text-muted-foreground">{index + 1}</span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{dish.item_name}</p>
            <p className="text-sm text-muted-foreground">{formatCurrency(dish.total_revenue)}</p>
            {/* How this dish compares with the top one on the list */}
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <div
                className={tone === "best" ? "h-full rounded-full bg-primary" : "h-full rounded-full bg-primary/40"}
                style={{ width: `${Math.max(4, (dish.total_quantity_sold / most) * 100)}%` }}
              />
            </div>
          </div>
          <p className="shrink-0 text-sm font-medium tabular-nums">{dish.total_quantity_sold} sold</p>
        </li>
      ))}
    </ol>
  );
}

export function BestSellersCard({ dishes, isToday }: { dishes: MenuItemAnalytics[]; isToday: boolean }) {
  const sold = dishes.filter((d) => d.total_quantity_sold > 0);
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
          <TrendingUp className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
          Best sellers
        </CardTitle>
      </CardHeader>
      <CardContent>
        {sold.length === 0 ? (
          <Empty>
            {isToday
              ? "No orders yet today. Orders appear here as tables order."
              : "No dishes were sold in this period."}
          </Empty>
        ) : (
          <RankedList dishes={sold} />
        )}
      </CardContent>
    </Card>
  );
}

// Only dishes that sold are ranked. Dishes with nothing sold are not a ranking, so they wait in a collapsed
// list. The server returns at most DISH_RANKING_SIZE of the lowest dishes, so a full list may be only part of
// the unsold dishes and the count says "10+".
export function LowPerformersCard({ dishes, isToday }: { dishes: MenuItemAnalytics[]; isToday: boolean }) {
  const sold = dishes.filter((d) => d.total_quantity_sold > 0);
  const unsold = dishes.filter((d) => d.total_quantity_sold <= 0);
  const unsoldCount = unsold.length >= DISH_RANKING_SIZE ? `${unsold.length}+` : String(unsold.length);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
          <TrendingDown className="h-4 w-4 text-destructive sm:h-5 sm:w-5" aria-hidden="true" />
          Low performers
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {sold.length > 0 ? (
          <RankedList dishes={sold} tone="low" />
        ) : (
          <Empty>
            {unsold.length > 0
              ? isToday
                ? "No dish has sold yet today."
                : "No dish has sold in this period."
              : "No dishes to compare yet. Add dishes to your menu to see how they sell."}
          </Empty>
        )}

        {unsold.length > 0 && (
          <details className="group rounded-md border">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
              <span>Not sold this period ({unsoldCount})</span>
              <ChevronDown aria-hidden="true" className="h-4 w-4 text-muted-foreground transition-transform duration-150 group-open:rotate-180" />
            </summary>
            <ul className="divide-y border-t px-3">
              {unsold.map((dish) => (
                <li key={dish.menu_item_id} className="py-2.5 text-sm">
                  {dish.item_name}
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
