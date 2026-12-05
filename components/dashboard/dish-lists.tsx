"use client";

import { motion } from "framer-motion";
import { ChevronDown, TrendingDown, TrendingUp } from "lucide-react";
import { useState } from "react";
import { CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DISH_RANKING_SIZE } from "@/lib/analytics/dish-ranking";
import type { DashboardMenuItems, MenuItemAnalytics } from "@/lib/types/order";
import { formatCalendarDay, formatCurrency } from "./format";
import { MotionCard, rowIn } from "./motion";
import { SegmentedControl } from "./segmented-control";

function Empty({ children }: { children: string }) {
  return <p className="py-2 text-sm text-muted-foreground">{children}</p>;
}

// A ranked row: position, dish, quantity sold and what it earned. The rows slide in one after another once their
// card has arrived.
function RankedList({ dishes }: { dishes: MenuItemAnalytics[] }) {
  return (
    <ol className="divide-y">
      {dishes.map((dish, index) => (
        <motion.li key={dish.menu_item_id} custom={index} variants={rowIn} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
          <span className="w-5 shrink-0 pt-0.5 text-sm tabular-nums text-muted-foreground">{index + 1}</span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{dish.item_name}</p>
            <p className="text-sm text-muted-foreground">{formatCurrency(dish.total_revenue)}</p>
          </div>
          <p className="shrink-0 text-sm font-medium tabular-nums">{dish.total_quantity_sold} sold</p>
        </motion.li>
      ))}
    </ol>
  );
}

type KindFilter = "all" | "food" | "drink";

const KIND_OPTIONS: readonly { value: KindFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "food", label: "Food" },
  { value: "drink", label: "Drinks" },
];

// All, Food and Drinks arrive together in every response, so the choice is only a view of what is loaded: it
// survives a change of dates and a live refresh, and a quick switch can never show a late answer.
export function BestSellersCard({ menuItems, isToday }: { menuItems: DashboardMenuItems; isToday: boolean }) {
  const [kind, setKind] = useState<KindFilter>("all");
  const lists: Record<KindFilter, MenuItemAnalytics[]> = {
    all: menuItems.best_sellers,
    food: menuItems.best_sellers_food,
    drink: menuItems.best_sellers_drink,
  };
  const sold = lists[kind].filter((d) => d.total_quantity_sold > 0);
  const { since, covers_period: covers } = menuItems.kind_record;
  const noun = kind === "food" ? "food" : "drinks";

  // Food and Drinks count only lines that recorded their kind when they were placed. Earlier sales are under All,
  // and the card says from when Food and Drinks start so an empty list is never read as "none sold".
  const sinceNote = since
    ? `Food and Drinks include sales from ${formatCalendarDay(since)}. Earlier sales are in All.`
    : "Food and Drinks count only orders placed from now on. Earlier sales are in All.";
  const emptyText =
    kind === "all"
      ? isToday
        ? "No orders yet today. Orders appear here as tables order."
        : "No dishes were sold in this period."
      : covers
        ? isToday
          ? `No ${noun} sold yet today.`
          : `No ${noun} sold in this period.`
        : since
          ? `No ${noun} recorded in this period. ${sinceNote}`
          : sinceNote;

  return (
    <MotionCard className="rounded-2xl">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
            <TrendingUp className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
            Best sellers
          </CardTitle>
          <SegmentedControl label="Best sellers: show" options={KIND_OPTIONS} value={kind} onChange={setKind} />
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {sold.length === 0 ? <Empty>{emptyText}</Empty> : <RankedList dishes={sold} />}
        {kind !== "all" && sold.length > 0 && !covers && <p className="text-xs text-muted-foreground">{sinceNote}</p>}
      </CardContent>
    </MotionCard>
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
    <MotionCard className="rounded-2xl">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
          <TrendingDown className="h-4 w-4 text-destructive sm:h-5 sm:w-5" aria-hidden="true" />
          Low performers
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {sold.length > 0 ? (
          <RankedList dishes={sold} />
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
    </MotionCard>
  );
}
