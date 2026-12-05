"use client";

import { motion } from "framer-motion";
import { Clock, Package2 } from "lucide-react";
import { CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ItemCombinationAnalytics, PeakHoursAnalytics } from "@/lib/types/order";
import { COMBINATION_SIZES, type CombinationSize } from "@/lib/analytics/combinations";
import { formatHour12 } from "./format";
import { SegmentedControl } from "./segmented-control";
import { EASE_OUT, MotionCard, rowIn } from "./motion";

export function BusiestHoursCard({ hours, isToday }: { hours: PeakHoursAnalytics[]; isToday: boolean }) {
  // Sort a copy: the data belongs to state and must not be reordered in place.
  const top = [...hours]
    .filter((h) => h.order_count > 0)
    .sort((a, b) => b.order_count - a.order_count || a.hour - b.hour)
    .slice(0, 5);
  const maxOrders = top[0]?.order_count ?? 1;

  return (
    <MotionCard className="rounded-2xl">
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
            {top.map((hour, i) => (
              <motion.li key={hour.hour} custom={i} variants={rowIn} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-medium">
                    {formatHour12(hour.hour)} to {formatHour12(hour.hour + 1)}
                  </span>
                  <span className="text-muted-foreground">
                    {hour.order_count} order{hour.order_count === 1 ? "" : "s"}
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                  {/* Fills from the left as its row arrives; a new count slides to its new length. */}
                  <motion.div
                    className="h-full origin-left rounded-full bg-primary transition-[width] duration-500"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{ duration: 0.9, ease: EASE_OUT, delay: 0.6 + i * 0.06 }}
                    style={{ width: `${(hour.order_count / maxOrders) * 100}%` }}
                  />
                </div>
              </motion.li>
            ))}
          </ul>
        )}
      </CardContent>
    </MotionCard>
  );
}

const SIZE_LABELS: Record<CombinationSize, string> = { 2: "2 items", 3: "3 items" };

// Dishes ordered together on the same bill. The owner picks pairs or triples; `loadedSize` is what `combinations`
// holds, so a list that is still loading for the new choice is never shown under the new label.
export function CombinationsCard({
  combinations,
  size,
  loadedSize,
  onSizeChange,
}: {
  combinations: ItemCombinationAnalytics[];
  size: CombinationSize;
  loadedSize: CombinationSize;
  onSizeChange: (size: CombinationSize) => void;
}) {
  const waiting = loadedSize !== size;
  return (
    <MotionCard className="rounded-2xl">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
            <Package2 className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
            Popular combinations
          </CardTitle>
          <SegmentedControl
            label="Dishes in a combination"
            options={COMBINATION_SIZES.map((option) => ({ value: option, label: SIZE_LABELS[option] }))}
            value={size}
            onChange={onSizeChange}
          />
        </div>
      </CardHeader>
      <CardContent>
        {waiting ? (
          <p role="status" className="py-2 text-sm text-muted-foreground">
            Loading {SIZE_LABELS[size]}...
          </p>
        ) : combinations.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">
            {loadedSize === 2
              ? "No combinations yet. Dishes that guests often order together appear here."
              : "No groups of three yet. Three dishes that guests often order together appear here."}
          </p>
        ) : (
          <ul className="divide-y">
            {combinations.map((combo, i) => (
              <motion.li key={combo.key} custom={i} variants={rowIn} className="space-y-1 py-3 first:pt-0 last:pb-0">
                <p className="break-words text-sm font-medium">{combo.items.map((item) => item.name).join(" + ")}</p>
                <p className="flex flex-wrap gap-x-4 text-sm text-muted-foreground">
                  <span>
                    {combo.combination_count} {combo.combination_count === 1 ? "order" : "orders"}
                  </span>
                  <span>{combo.percentage.toFixed(1)}% of orders</span>
                </p>
              </motion.li>
            ))}
          </ul>
        )}
      </CardContent>
    </MotionCard>
  );
}
