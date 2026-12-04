// Shared by GET /api/analytics/dashboard (period switches and live refreshes) and the
// dashboard page, which renders the first period on the server so the numbers arrive
// with the page instead of after a second round trip from the browser.
import {
  getItemCombinations,
  getMenuItemAnalytics,
  getPeakHoursAnalytics,
  getRevenueAnalytics,
} from "@/lib/actions/analytics/actions";
import { type CombinationSize, DEFAULT_COMBINATION_SIZE } from "@/lib/analytics/combinations";
import { DISH_RANKING_SIZE } from "@/lib/analytics/dish-ranking";
import {
  AnalyticsTimeRange,
  DashboardMenuItems,
  ItemCombinationAnalytics,
  PeakHoursAnalytics,
  RevenueAnalytics,
} from "@/lib/types/order";

export interface DashboardAnalytics {
  revenue: RevenueAnalytics;
  menuItems: DashboardMenuItems;
  peakHours: PeakHoursAnalytics[];
  combinations: ItemCombinationAnalytics[];
  /** How many dishes each combination holds. The answer says which it is, so a page never has to guess. */
  combinationSize: CombinationSize;
}

// `limit` sizes the combinations list and `size` (2 or 3) says how many dishes a combination holds; the best and low dish lists always show DISH_RANKING_SIZE dishes.
export async function loadDashboardAnalytics(
  timeRange: AnalyticsTimeRange,
  limit = 5,
  size: CombinationSize = DEFAULT_COMBINATION_SIZE,
): Promise<{ success: true; data: DashboardAnalytics } | { success: false; error: string }> {
  const [revenue, menuItems, peakHours, combinations] = await Promise.all([
    getRevenueAnalytics(timeRange),
    getMenuItemAnalytics(timeRange, DISH_RANKING_SIZE),
    getPeakHoursAnalytics(timeRange),
    getItemCombinations(timeRange, limit, size),
  ]);

  if (!revenue.success || !revenue.analytics)
    return { success: false, error: revenue.error ?? "Failed to load revenue" };
  if (!menuItems.success)
    return { success: false, error: menuItems.error ?? "Failed to load menu items" };
  if (!peakHours.success)
    return { success: false, error: peakHours.error ?? "Failed to load peak hours" };
  if (!combinations.success)
    return { success: false, error: combinations.error ?? "Failed to load combinations" };

  return {
    success: true,
    data: {
      revenue: revenue.analytics,
      menuItems: {
        best_sellers: menuItems.best_sellers || [],
        worst_sellers: menuItems.worst_sellers || [],
        best_sellers_food: menuItems.best_sellers_food || [],
        best_sellers_drink: menuItems.best_sellers_drink || [],
        kind_record: menuItems.kind_record ?? { since: null, covers_period: false },
      },
      peakHours: peakHours.analytics || [],
      combinations: combinations.combinations || [],
      combinationSize: size,
    },
  };
}
