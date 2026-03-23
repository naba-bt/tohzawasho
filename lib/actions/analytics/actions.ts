"use server";
// lib/actions/analytics/actions.ts

import { unstable_cache } from "next/cache";
import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
import {
  AnalyticsTimeRange,
  ItemCombinationAnalytics,
  MenuItemAnalytics,
  Order,
  OrderItemDetail,
  PeakHoursAnalytics,
  RevenueAnalytics,
} from "@/lib/types/order";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Returns the business_id for the current user (owner OR waiter). */
async function getCurrentUserBusinessId(): Promise<string | null> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  // Try owner first
  const { data: businessInfo } = await supabase
    .from("business_information")
    .select("id")
    .eq("user_id", user.id)
    .single();
  if (businessInfo?.id) return businessInfo.id;

  // Fallback: waiter
  const { data: profile } = await supabase
    .from("user_profiles")
    .select("employer_business_id")
    .eq("id", user.id)
    .single();
  return profile?.employer_business_id || null;
}

/** Parse time range to get start and end dates */
function getDateRange(timeRange: AnalyticsTimeRange): {
  startDate: Date;
  endDate: Date;
} {
  const now = new Date();
  let startDate: Date;
  let endDate = new Date(now);

  if (timeRange.start_date && timeRange.end_date) {
    // Custom date range
    startDate = new Date(timeRange.start_date);
    startDate.setHours(0, 0, 0, 0);
    endDate = new Date(timeRange.end_date);
    endDate.setHours(23, 59, 59, 999);
  } else if (timeRange.period === "daily") {
    // Last 30 days including today
    startDate = new Date(now);
    startDate.setDate(startDate.getDate() - 29);
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(23, 59, 59, 999);
  } else if (timeRange.period === "weekly") {
    // Last 12 weeks
    startDate = new Date(now);
    startDate.setDate(startDate.getDate() - 12 * 7); // 12 weeks back
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(23, 59, 59, 999);
  } else if (timeRange.period === "monthly") {
    // Last 12 months
    startDate = new Date(now);
    startDate.setMonth(startDate.getMonth() - 11);
    startDate.setDate(1);
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(23, 59, 59, 999);
  } else if (timeRange.period === "yearly") {
    // Last 5 years
    startDate = new Date(now);
    startDate.setFullYear(startDate.getFullYear() - 4);
    startDate.setMonth(0);
    startDate.setDate(1);
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(23, 59, 59, 999);
  } else {
    // Default to last 30 days
    startDate = new Date(now);
    startDate = new Date(now);
    startDate.setDate(startDate.getDate() - 29);
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(23, 59, 59, 999);
  }

  return { startDate, endDate };
}

/** Parse time range to get current period dates (for menu items analytics) */
function getCurrentPeriodDateRange(timeRange: AnalyticsTimeRange): {
  startDate: Date;
  endDate: Date;
} {
  const now = new Date();
  let startDate: Date;
  let endDate = new Date(now);

  if (timeRange.start_date && timeRange.end_date) {
    // Custom date range
    startDate = new Date(timeRange.start_date);
    startDate.setHours(0, 0, 0, 0);
    endDate = new Date(timeRange.end_date);
    endDate.setHours(23, 59, 59, 999);
  } else if (timeRange.period === "daily") {
    // Today only
    startDate = new Date(now);
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(23, 59, 59, 999);
  } else if (timeRange.period === "weekly") {
    // This week (Monday to Sunday)
    const dayOfWeek = now.getDay();
    const diff = dayOfWeek === 0 ? 6 : dayOfWeek - 1; // Calculate days since Monday
    startDate = new Date(now);
    startDate.setDate(now.getDate() - diff); // Go back to Monday
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(23, 59, 59, 999);
  } else if (timeRange.period === "monthly") {
    // This month (1st to last day)
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(23, 59, 59, 999);
  } else if (timeRange.period === "yearly") {
    // This year (Jan 1 to Dec 31)
    startDate = new Date(now.getFullYear(), 0, 1);
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(23, 59, 59, 999);
  } else {
    // Default to today
    startDate = new Date(now);
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(23, 59, 59, 999);
  }

  return { startDate, endDate };
}

/** Fill in missing dates with zero revenue */
function fillDailyRevenue(
  revenueMap: Map<string, { revenue: number; orders: number }>,
  startDate: Date,
  endDate: Date,
): Array<{ date: string; revenue: number; orders: number }> {
  const result: Array<{ date: string; revenue: number; orders: number }> = [];
  const current = new Date(startDate);
  current.setHours(0, 0, 0, 0);

  const endDateNorm = new Date(endDate);
  endDateNorm.setHours(23, 59, 59, 999);

  while (current.getTime() <= endDateNorm.getTime()) {
    // Use local date to avoid timezone issues
    const year = current.getFullYear();
    const month = String(current.getMonth() + 1).padStart(2, "0");
    const day = String(current.getDate()).padStart(2, "0");
    const dateKey = `${year}-${month}-${day}`;
    const data = revenueMap.get(dateKey) || { revenue: 0, orders: 0 };
    result.push({
      date: dateKey,
      revenue: data.revenue,
      orders: data.orders,
    });
    current.setDate(current.getDate() + 1);
  }

  return result;
}

/** Fill in missing weeks with zero revenue */
function fillWeeklyRevenue(
  revenueMap: Map<string, { revenue: number; orders: number }>,
  startDate: Date,
  endDate: Date,
): Array<{ date: string; revenue: number; orders: number }> {
  const result: Array<{ date: string; revenue: number; orders: number }> = [];
  const current = new Date(startDate);

  // Get Monday of the start week
  const dayOfWeek = current.getDay();
  const diff = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  current.setDate(current.getDate() - diff);
  current.setHours(0, 0, 0, 0);

  const endDateNorm = new Date(endDate);
  endDateNorm.setHours(0, 0, 0, 0);

  while (current.getTime() <= endDateNorm.getTime()) {
    // Use local date to avoid timezone issues
    const year = current.getFullYear();
    const month = String(current.getMonth() + 1).padStart(2, "0");
    const day = String(current.getDate()).padStart(2, "0");
    const weekKey = `${year}-${month}-${day}`;
    const data = revenueMap.get(weekKey) || { revenue: 0, orders: 0 };
    result.push({
      date: weekKey,
      revenue: data.revenue,
      orders: data.orders,
    });
    current.setDate(current.getDate() + 7); // Move to next week
  }

  return result;
}

/** Fill in missing months with zero revenue */
function fillMonthlyRevenue(
  revenueMap: Map<string, { revenue: number; orders: number }>,
  startDate: Date,
  endDate: Date,
): Array<{ date: string; revenue: number; orders: number }> {
  const result: Array<{ date: string; revenue: number; orders: number }> = [];

  // Get first day of start month
  const startYear = startDate.getFullYear();
  const startMonth = startDate.getMonth();

  // Get first day of end month (include the entire end month)
  const endYear = endDate.getFullYear();
  const endMonth = endDate.getMonth();

  let currentYear = startYear;
  let currentMonth = startMonth;

  while (
    currentYear < endYear ||
    (currentYear === endYear && currentMonth <= endMonth)
  ) {
    const monthKey =
      currentYear === startYear && currentMonth < 10
        ? `${currentYear}-0${currentMonth + 1}`
        : currentMonth < 10
          ? `${currentYear}-0${currentMonth + 1}`
          : `${currentYear}-${currentMonth + 1}`;

    const data = revenueMap.get(monthKey) || { revenue: 0, orders: 0 };
    result.push({
      date:
        currentMonth < 9
          ? `${currentYear}-0${currentMonth + 1}-01`
          : `${currentYear}-${currentMonth + 1}-01`,
      revenue: data.revenue,
      orders: data.orders,
    });

    // Move to next month
    currentMonth++;
    if (currentMonth > 11) {
      currentMonth = 0;
      currentYear++;
    }
  }

  return result;
}

/** Fill in missing years with zero revenue */
function fillYearlyRevenue(
  revenueMap: Map<string, { revenue: number; orders: number }>,
  startDate: Date,
  endDate: Date,
): Array<{ date: string; revenue: number; orders: number }> {
  const result: Array<{ date: string; revenue: number; orders: number }> = [];
  let currentYear = startDate.getFullYear();
  const endYear = endDate.getFullYear();

  while (currentYear <= endYear) {
    const yearKey = currentYear.toString();
    const data = revenueMap.get(yearKey) || { revenue: 0, orders: 0 };
    result.push({
      date: `${yearKey}-01-01`, // Store as first day of year
      revenue: data.revenue,
      orders: data.orders,
    });
    currentYear++;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Revenue Analytics
// ---------------------------------------------------------------------------

export async function getRevenueAnalytics(
  timeRange: AnalyticsTimeRange,
): Promise<{
  success: boolean;
  analytics?: RevenueAnalytics;
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const getCachedStats = unstable_cache(
      async () => {
        const supabase = supabaseAdmin;
        const { startDate, endDate } = getDateRange(timeRange);

    // Fetch completed orders with payment timestamps from payments table
    const { data: orders, error: ordersError } = await supabase
      .from("orders")
      .select(
        `
        *,
        payments!inner(created_at)
      `,
      )
      .eq("business_id", businessId)
      .eq("payment_status", "completed")
      .gte("payments.created_at", startDate.toISOString())
      .lte("payments.created_at", endDate.toISOString());

    if (ordersError) throw ordersError;

    const ordersList = (orders || []) as Order[];

    // Even if no orders, return filled time periods with zeros
    let dailyRevenueForEmpty: Array<{
      date: string;
      revenue: number;
      orders: number;
    }> = [];

    if (timeRange.period === "weekly") {
      dailyRevenueForEmpty = fillWeeklyRevenue(new Map(), startDate, endDate);
    } else if (timeRange.period === "monthly") {
      dailyRevenueForEmpty = fillMonthlyRevenue(new Map(), startDate, endDate);
    } else if (timeRange.period === "yearly") {
      dailyRevenueForEmpty = fillYearlyRevenue(new Map(), startDate, endDate);
    } else {
      dailyRevenueForEmpty = fillDailyRevenue(new Map(), startDate, endDate);
    }

    if (ordersList.length === 0) {
      return {
        success: true,
        analytics: {
          total_revenue: 0,
          total_orders: 0,
          average_order_value: 0,
          total_tax_collected: 0,
          total_service_charge_collected: 0,
          revenue_breakdown: {
            subtotal: 0,
            gst: 0,
            service_charge: 0,
          },
          daily_revenue: dailyRevenueForEmpty,
          current_period_revenue: 0,
          current_period_orders: 0,
          current_period_gst: 0,
          current_period_service_charge: 0,
        },
      };
    }

    // Calculate totals
    let totalRevenue = 0;
    let totalSubtotal = 0;
    let totalGst = 0;
    let totalServiceCharge = 0;

    const revenueMap = new Map<string, { revenue: number; orders: number }>();

    ordersList.forEach((order) => {
      const revenue = Number(order.total);
      const subtotal = Number(order.subtotal);
      const gstRate = Number(order.gst_rate || 0);
      const serviceChargeRate = Number(order.service_charge_rate || 0);

      const gst = subtotal * (gstRate / 100);
      const serviceCharge = subtotal * (serviceChargeRate / 100);

      totalRevenue += revenue;
      totalSubtotal += subtotal;
      totalGst += gst;
      totalServiceCharge += serviceCharge;

      // Group revenue by time period using payment date
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const orderWithPayment = order as any;
      let paymentDate = null;

      // Handle both array and object response from Supabase join
      if (
        Array.isArray(orderWithPayment.payments) &&
        orderWithPayment.payments.length > 0
      ) {
        paymentDate = orderWithPayment.payments[0].created_at;
      } else if (orderWithPayment.payments?.created_at) {
        paymentDate = orderWithPayment.payments.created_at;
      }

      if (paymentDate) {
        const paymentDateTime = new Date(paymentDate);
        let key: string;

        if (timeRange.period === "weekly") {
          // Group by week (Monday of the week)
          const dayOfWeek = paymentDateTime.getDay();
          const diff = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
          const monday = new Date(paymentDateTime);
          monday.setDate(monday.getDate() - diff);
          // Use local date to avoid timezone issues
          const year = monday.getFullYear();
          const month = String(monday.getMonth() + 1).padStart(2, "0");
          const day = String(monday.getDate()).padStart(2, "0");
          key = `${year}-${month}-${day}`;
        } else if (timeRange.period === "monthly") {
          // Group by month (YYYY-MM)
          const year = paymentDateTime.getFullYear();
          const month = String(paymentDateTime.getMonth() + 1).padStart(2, "0");
          key = `${year}-${month}`;
        } else if (timeRange.period === "yearly") {
          // Group by year (YYYY)
          key = paymentDateTime.getFullYear().toString();
        } else {
          // Daily grouping (default for "daily" and custom)
          const year = paymentDateTime.getFullYear();
          const month = String(paymentDateTime.getMonth() + 1).padStart(2, "0");
          const day = String(paymentDateTime.getDate()).padStart(2, "0");
          key = `${year}-${month}-${day}`;
        }

        const existing = revenueMap.get(key) || { revenue: 0, orders: 0 };
        revenueMap.set(key, {
          revenue: existing.revenue + revenue,
          orders: existing.orders + 1,
        });
      }
    });

    // Fill in missing periods with zero revenue
    let dailyRevenue: Array<{ date: string; revenue: number; orders: number }>;

    if (timeRange.period === "weekly") {
      dailyRevenue = fillWeeklyRevenue(revenueMap, startDate, endDate);
    } else if (timeRange.period === "monthly") {
      dailyRevenue = fillMonthlyRevenue(revenueMap, startDate, endDate);
    } else if (timeRange.period === "yearly") {
      dailyRevenue = fillYearlyRevenue(revenueMap, startDate, endDate);
    } else {
      // Daily for "daily" and custom ranges
      dailyRevenue = fillDailyRevenue(revenueMap, startDate, endDate);
    }

    // Calculate current period revenue (today/this week/this month/this year)
    let currentPeriodRevenue = 0;
    let currentPeriodOrders = 0;
    let currentPeriodGst = 0;
    let currentPeriodServiceCharge = 0;

    // For custom date ranges, current period is the same as the selected range
    if (timeRange.period && timeRange.period !== "custom") {
      const { startDate: currentStart, endDate: currentEnd } =
        getCurrentPeriodDateRange(timeRange);

      ordersList.forEach((order) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const orderWithPayment = order as any;
        let paymentDate = null;

        if (
          Array.isArray(orderWithPayment.payments) &&
          orderWithPayment.payments.length > 0
        ) {
          paymentDate = orderWithPayment.payments[0].created_at;
        } else if (orderWithPayment.payments?.created_at) {
          paymentDate = orderWithPayment.payments.created_at;
        }

        if (paymentDate) {
          const paymentDateTime = new Date(paymentDate);
          if (
            paymentDateTime >= currentStart &&
            paymentDateTime <= currentEnd
          ) {
            const subtotal = Number(order.subtotal);
            const gstRate = Number(order.gst_rate || 0);
            const serviceChargeRate = Number(order.service_charge_rate || 0);
            const gst = subtotal * (gstRate / 100);
            const serviceCharge = subtotal * (serviceChargeRate / 100);

            currentPeriodRevenue += Number(order.total);
            currentPeriodOrders += 1;
            currentPeriodGst += gst;
            currentPeriodServiceCharge += serviceCharge;
          }
        }
      });
    } else {
      // For custom ranges, current period is the same as total
      currentPeriodRevenue = totalRevenue;
      currentPeriodOrders = ordersList.length;
      currentPeriodGst = totalGst;
      currentPeriodServiceCharge = totalServiceCharge;
    }

    const analytics: RevenueAnalytics = {
      total_revenue: totalRevenue,
      total_orders: ordersList.length,
      average_order_value: totalRevenue / ordersList.length,
      total_tax_collected: totalGst,
      total_service_charge_collected: totalServiceCharge,
      revenue_breakdown: {
        subtotal: totalSubtotal,
        gst: totalGst,
        service_charge: totalServiceCharge,
      },
      daily_revenue: dailyRevenue,
      current_period_revenue: currentPeriodRevenue,
      current_period_orders: currentPeriodOrders,
      current_period_gst: currentPeriodGst,
      current_period_service_charge: currentPeriodServiceCharge,
    };

    return { success: true, analytics };
      },
      [`revenue-analytics-${businessId}-${JSON.stringify(timeRange)}`],
      { revalidate: 300 } // 5 minutes
    );

    return await getCachedStats();
  } catch (error) {
    console.error("Error fetching revenue analytics:", error);
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to fetch revenue analytics",
    };
  }
}

// ---------------------------------------------------------------------------
// Menu Item Analytics (Best & Worst Sellers)
// ---------------------------------------------------------------------------

export async function getMenuItemAnalytics(
  timeRange: AnalyticsTimeRange,
  limit?: number,
): Promise<{
  success: boolean;
  best_sellers?: MenuItemAnalytics[];
  worst_sellers?: MenuItemAnalytics[];
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();
    const { startDate, endDate } = getCurrentPeriodDateRange(timeRange);

    // Fetch completed orders with payment timestamps from payments table
    const { data: orders, error: ordersError } = await supabase
      .from("orders")
      .select(
        `
        *,
        payments!inner(created_at)
      `,
      )
      .eq("business_id", businessId)
      .eq("payment_status", "completed")
      .gte("payments.created_at", startDate.toISOString())
      .lte("payments.created_at", endDate.toISOString());

    if (ordersError) throw ordersError;

    const ordersList = (orders || []) as Order[];

    // Aggregate item data
    const itemMap = new Map<
      string,
      {
        item_name: string;
        total_quantity: number;
        total_revenue: number;
        order_count: number;
        total_price_sum: number;
      }
    >();

    ordersList.forEach((order) => {
      const items = order.items as OrderItemDetail[];
      items.forEach((item) => {
        const key = item.menu_item_id;
        const existing = itemMap.get(key) || {
          item_name: item.item_name,
          total_quantity: 0,
          total_revenue: 0,
          order_count: 0,
          total_price_sum: 0,
        };

        itemMap.set(key, {
          item_name: item.item_name,
          total_quantity: existing.total_quantity + item.quantity,
          total_revenue: existing.total_revenue + item.subtotal,
          order_count: existing.order_count + 1,
          total_price_sum: existing.total_price_sum + item.subtotal,
        });
      });
    });

    // Convert to array and calculate averages
    const analytics: MenuItemAnalytics[] = Array.from(itemMap.entries()).map(
      ([menu_item_id, data]) => ({
        menu_item_id,
        item_name: data.item_name,
        total_quantity_sold: data.total_quantity,
        total_revenue: data.total_revenue,
        order_count: data.order_count,
        average_price: data.total_revenue / data.total_quantity,
      }),
    );

    // Sort by quantity sold
    const sortedByQuantity = [...analytics].sort(
      (a, b) => b.total_quantity_sold - a.total_quantity_sold,
    );

    const limitValue = limit || 10;
    const bestSellers = sortedByQuantity.slice(0, limitValue);
    const worstSellers = sortedByQuantity.slice(-limitValue).reverse();

    return {
      success: true,
      best_sellers: bestSellers,
      worst_sellers: worstSellers,
    };
  } catch (error) {
    console.error("Error fetching menu item analytics:", error);
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to fetch menu item analytics",
    };
  }
}

// ---------------------------------------------------------------------------
// Peak Hours Analytics
// ---------------------------------------------------------------------------

export async function getPeakHoursAnalytics(
  timeRange: AnalyticsTimeRange,
): Promise<{
  success: boolean;
  analytics?: PeakHoursAnalytics[];
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();
    const { startDate, endDate } = getCurrentPeriodDateRange(timeRange);

    // Fetch orders by creation time (when orders were placed)
    const { data: orders, error: ordersError } = await supabase
      .from("orders")
      .select("*")
      .eq("business_id", businessId)
      .gte("created_at", startDate.toISOString())
      .lte("created_at", endDate.toISOString());

    if (ordersError) throw ordersError;

    const ordersList = (orders || []) as Order[];

    // Group by hour (based on when order was created)
    const hourlyMap = new Map<
      number,
      { order_count: number; revenue: number }
    >();

    ordersList.forEach((order) => {
      if (order.created_at) {
        const hour = new Date(order.created_at).getHours();
        const existing = hourlyMap.get(hour) || { order_count: 0, revenue: 0 };
        hourlyMap.set(hour, {
          order_count: existing.order_count + 1,
          revenue: existing.revenue + Number(order.total),
        });
      }
    });

    // Convert to array and sort by hour
    const analytics: PeakHoursAnalytics[] = Array.from(hourlyMap.entries())
      .map(([hour, data]) => ({
        hour,
        order_count: data.order_count,
        revenue: data.revenue,
      }))
      .sort((a, b) => a.hour - b.hour);

    return { success: true, analytics };
  } catch (error) {
    console.error("Error fetching peak hours analytics:", error);
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to fetch peak hours analytics",
    };
  }
}

// ---------------------------------------------------------------------------
// Item Combinations Analytics (Items frequently ordered together)
// ---------------------------------------------------------------------------

export async function getItemCombinations(
  timeRange: AnalyticsTimeRange,
  limit?: number,
): Promise<{
  success: boolean;
  combinations?: ItemCombinationAnalytics[];
  error?: string;
}> {
  try {
    const businessId = await getCurrentUserBusinessId();
    if (!businessId) return { success: false, error: "Business not found" };

    const supabase = await createSupabaseServerClient();
    const { startDate, endDate } = getCurrentPeriodDateRange(timeRange);

    // Fetch completed orders with payment timestamps from payments table
    const { data: orders, error: ordersError } = await supabase
      .from("orders")
      .select(
        `
        *,
        payments!inner(created_at)
      `,
      )
      .eq("business_id", businessId)
      .eq("payment_status", "completed")
      .gte("payments.created_at", startDate.toISOString())
      .lte("payments.created_at", endDate.toISOString());

    if (ordersError) throw ordersError;

    const ordersList = (orders || []) as Order[];

    if (ordersList.length === 0) {
      return { success: true, combinations: [] };
    }

    // Create a map to track item combinations
    // Key: "item1_id:item2_id" (sorted to avoid duplicates)
    const combinationMap = new Map<
      string,
      {
        item1_id: string;
        item1_name: string;
        item2_id: string;
        item2_name: string;
        count: number;
        revenue: number;
      }
    >();

    // Analyze each order for item combinations
    ordersList.forEach((order) => {
      const items = order.items as OrderItemDetail[];

      // For each pair of items in the order
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const item1 = items[i];
          const item2 = items[j];

          // Create a consistent key (alphabetically sorted by ID)
          const [first, second] =
            item1.menu_item_id < item2.menu_item_id
              ? [item1, item2]
              : [item2, item1];

          const key = `${first.menu_item_id}:${second.menu_item_id}`;

          const existing = combinationMap.get(key) || {
            item1_id: first.menu_item_id,
            item1_name: first.item_name,
            item2_id: second.menu_item_id,
            item2_name: second.item_name,
            count: 0,
            revenue: 0,
          };

          combinationMap.set(key, {
            ...existing,
            count: existing.count + 1,
            revenue: existing.revenue + Number(order.total),
          });
        }
      }
    });

    // Convert to array and calculate percentages
    const combinations: ItemCombinationAnalytics[] = Array.from(
      combinationMap.entries(),
    ).map(([, data]) => ({
      item1_id: data.item1_id,
      item1_name: data.item1_name,
      item2_id: data.item2_id,
      item2_name: data.item2_name,
      combination_count: data.count,
      percentage: (data.count / ordersList.length) * 100,
      total_revenue: data.revenue,
    }));

    // Sort by combination count (most frequent first)
    const sortedCombinations = combinations.sort(
      (a, b) => b.combination_count - a.combination_count,
    );

    // Apply limit
    const limitValue = limit || 10;
    const result = sortedCombinations.slice(0, limitValue);

    return { success: true, combinations: result };
  } catch (error) {
    console.error("Error fetching item combinations analytics:", error);
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to fetch item combinations analytics",
    };
  }
}
