import type { CombinationSize } from "@/lib/analytics/combinations";
import type {
  ItemCombinationAnalytics,
  MenuItemAnalytics,
  PeakHoursAnalytics,
  RevenueAnalytics,
} from "@/lib/types/order";

export type TimePeriod = "daily" | "weekly" | "monthly" | "yearly" | "custom";

export type DateRange = { start: string; end: string }; // YYYY-MM-DD

/**
 * One response from the analytics API, stored together with the period it was loaded for. Every label on the
 * page (chart axis, headings, summary line) is derived from this, never from the period the owner just
 * clicked, so data and labels can never disagree while a new period is loading.
 */
export type LoadedAnalytics = {
  period: TimePeriod;
  range: DateRange | null;
  revenue: RevenueAnalytics;
  menuItems: {
    best_sellers: MenuItemAnalytics[];
    worst_sellers: MenuItemAnalytics[];
  };
  peakHours: PeakHoursAnalytics[];
  combinations: ItemCombinationAnalytics[];
  /** How many dishes each combination holds: the size this response was loaded for. */
  combinationSize: CombinationSize;
};
