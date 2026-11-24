// Shared by GET /api/analytics/dashboard (period switches and live refreshes) and the
// dashboard page, which renders the first period on the server so the numbers arrive
// with the page instead of after a second round trip from the browser.
import {
  getItemCombinations,
  getMenuItemAnalytics,
  getPeakHoursAnalytics,
  getRevenueAnalytics,
} from "@/lib/actions/analytics/actions";
import { DISH_RANKING_SIZE } from "@/lib/analytics/dish-ranking";
import {
  AnalyticsTimeRange,
  ItemCombinationAnalytics,
  MenuItemAnalytics,
  PeakHoursAnalytics,
  RevenueAnalytics,
} from "@/lib/types/order";

export interface DashboardAnalytics {
  revenue: RevenueAnalytics;
  menuItems: {
    best_sellers: MenuItemAnalytics[];
    worst_sellers: MenuItemAnalytics[];
  };
  peakHours: PeakHoursAnalytics[];
  combinations: ItemCombinationAnalytics[];
}

// `limit` sizes the combinations list; the best and low dish lists always show DISH_RANKING_SIZE dishes.
export async function loadDashboardAnalytics(
  timeRange: AnalyticsTimeRange,
  limit = 5,
): Promise<{ success: true; data: DashboardAnalytics } | { success: false; error: string }> {
  const [revenue, menuItems, peakHours, combinations] = await Promise.all([
    getRevenueAnalytics(timeRange),
    getMenuItemAnalytics(timeRange, DISH_RANKING_SIZE),
    getPeakHoursAnalytics(timeRange),
    getItemCombinations(timeRange, limit),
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
      },
      peakHours: peakHours.analytics || [],
      combinations: combinations.combinations || [],
    },
  };
}
