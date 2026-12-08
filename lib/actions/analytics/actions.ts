"use server";
// lib/actions/analytics/actions.ts

import { unstable_cache } from "next/cache";
import { requirePermission } from "@/lib/auth/roles";
import { supabaseAdmin } from "@/lib/supabase/server";
import {
  AnalyticsTimeRange,
  ItemCombinationAnalytics,
  KindRecord,
  MenuItemAnalytics,
  OrderItemDetail,
  PeakHoursAnalytics,
  RevenueAnalytics,
} from "@/lib/types/order";
import {
  fillDailyRevenue,
  fillHourlyRevenue,
  fillMonthlyRevenue,
  getDateRange,
  revenueBucketKey,
} from "@/lib/utils/analytics-dates";
import { APP_TIME_ZONE } from "@/lib/utils/timezone";
import {
  countCombinations,
  DEFAULT_COMBINATION_SIZE,
  type CombinationSize,
} from "@/lib/analytics/combinations";
import { dayCloseEnabled } from "@/lib/billing/switches";
import { cashShare } from "@/lib/billing/cash-share";
import { resolveDayWindow, type DayWindow } from "@/lib/day/window";
import { paymentFigures, type PaymentFigures, type PaymentFiguresInput } from "@/lib/billing/payment-figures";
import { readKindSince, readMenuDishes } from "@/lib/analytics/dish-catalog";
import { bestDishes, DISH_RANKING_SIZE, rankDishes } from "@/lib/analytics/dish-ranking";
import { salesByKind } from "@/lib/analytics/dish-sales";

// Read once at load, while resolveDayWindow reads the switch on every call. They agree because the env never changes while the server runs (it is set in .env and the app restarted); a cache entry made with it on is never served with it off.
const dayKey = dayCloseEnabled() ? "-days" : "";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Who may read analytics: `analytics:view` (lib/auth/permissions.ts): the owner, and a restaurant admin or a waiter only
 * when the owner has granted it. Kitchen and bar are refused: this is revenue.
 *
 * Every public function below calls this BEFORE it reads or builds a cache entry. The cached results
 * are keyed by business, not by user, so the check has to happen on every request; and the check
 * itself is not cached across requests, so a removed or changed employee loses access immediately
 * (it used to resolve the business through a one-hour cache). Per-request memoisation comes from
 * getCurrentUserContext.
 */
async function requireAnalyticsAccess(): Promise<
  { ok: true; businessId: string } | { ok: false; error: string }
> {
  const access = await requirePermission("analytics:view");
  if (!access.ok) return { ok: false, error: access.error };
  if (!access.businessId) return { ok: false, error: "Business not found" };
  return { ok: true, businessId: access.businessId };
}

/** Parse time range to get current period dates (for menu items analytics) */
function getCurrentPeriodDateRange(timeRange: AnalyticsTimeRange): {
  startDate: Date;
  endDate: Date;
} {
  return getDateRange(timeRange);
}

/**
 * A completed order with only the columns the analytics read, plus its payment
 * timestamp. `items` is the bulk of an order row (about 85%) but only the item
 * analytics need it, so everything else on the row (ids, notes, status
 * timestamps) is no longer downloaded.
 */
interface CompletedOrderRow {
  /** 'table' (dine in) or 'takeaway'; rows from before the column existed, or test rows without it, count as dine in. */
  kind?: string | null;
  total: number;
  subtotal: number;
  gst_rate: number | null;
  service_charge_rate: number | null;
  items: OrderItemDetail[];
  // Supabase returns the joined payment as an object or a one-element array.
  payments: PaymentRow | PaymentRow[] | null;
}

/** The payment columns the money figures need: when it was paid, what was received, and the snapshot if it has one. */
type PaymentRow = PaymentFiguresInput & {
  created_at: string;
  bank_name: string | null;
  participants_json?: Array<{ bank_name?: string | null; amount?: number | string | null }> | null;
};

/** The payment of an order, whichever shape the join returned. */
function getPayment(order: CompletedOrderRow): PaymentRow | null {
  const { payments } = order;
  return Array.isArray(payments) ? (payments[0] ?? null) : payments;
}

/** The payment timestamp of an order. */
function getPaymentDate(order: CompletedOrderRow): string | null {
  return getPayment(order)?.created_at ?? null;
}

/**
 * What the order's payment is worth (billing 2/5): money received from the payment row, GST and service charge from
 * its snapshot when it has one, else worked out from the order as always. Never the order's total, which is the bill
 * before any discount. One payment row per order, so a combined payment's rows are each counted once.
 */
function figuresOf(order: CompletedOrderRow): PaymentFigures {
  return paymentFigures(getPayment(order) ?? { total_amount: order.total }, order);
}

/** How much of an order's money (`net`) was paid in cash; the rest came through a bank app (lib/billing/cash-share.ts). */
function cashOf(order: CompletedOrderRow, net: number): number {
  return cashShare(getPayment(order), net);
}

// Reads that are already running, so that the revenue, best-seller and
// combination analytics (requested together by the dashboard) share one
// database read when their caches are cold instead of each running their own.
const inFlightOrderReads = new Map<string, Promise<CompletedOrderRow[]>>();

/** Completed orders paid within the time range, as the analytics need them. */
function fetchCompletedOrders(
  businessId: string,
  timeRange: AnalyticsTimeRange,
  days: DayWindow | null = null,
): Promise<CompletedOrderRow[]> {
  const { startDate, endDate } = days ?? getDateRange(timeRange);
  const key = `${businessId}:${startDate.toISOString()}:${endDate.toISOString()}:${days ? "days" : "calendar"}`;

  const running = inFlightOrderReads.get(key);
  if (running) return running;

  const read = (async () => {
    const { data, error } = await supabaseAdmin
      .from("orders")
      .select(
        "kind, total, subtotal, gst_rate, service_charge_rate, items, payments!inner(created_at, bank_name, participants_json, total_amount, calc_policy_version, subtotal_before_discount, discount_amount, gst_amount, service_charge_amount, net_due, packaging_amount)",
      )
      .eq("business_id", businessId)
      .eq("payment_status", "completed")
      .gte("payments.created_at", startDate.toISOString())
      .lte("payments.created_at", endDate.toISOString());

    if (error) throw error;
    const rows = (data ?? []) as unknown as CompletedOrderRow[];
    // By business day: keep the payments whose day belongs to the period (a night after midnight stays with the day it began).
    return days ? rows.filter((order) => { const at = getPaymentDate(order); return at !== null && days.includes(new Date(at)); }) : rows;
  })().finally(() => {
    inFlightOrderReads.delete(key);
  });

  inFlightOrderReads.set(key, read);
  return read;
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
    const access = await requireAnalyticsAccess();
    if (!access.ok) return { success: false, error: access.error };
    const { businessId } = access;

    const getCachedStats = unstable_cache(
      async () => {
        const days = await resolveDayWindow(businessId, timeRange);
        // The chart runs to the period's own end, not to where payments are read until (a night may run past it).
        const { startDate } = days ?? getDateRange(timeRange);
        const endDate = days ? days.periodEnd : getDateRange(timeRange).endDate;
        // Where a payment's bar is: by hour for the open day, else by the business day's label (its month for the year).
        const bucketOf = (paidAt: Date): string => {
          if (!days) return revenueBucketKey(paidAt, timeRange.period);
          if (days.openDayOnly) return revenueBucketKey(paidAt, "daily");
          const label = days.labelOf(paidAt);
          return timeRange.period === "yearly" ? label.slice(0, 7) : label;
        };
        const fillHours = (map: Map<string, { revenue: number; orders: number }>) =>
          fillHourlyRevenue(map, startDate, endDate, new Date(), days?.openDayOnly === true);

    const ordersList = await fetchCompletedOrders(businessId, timeRange, days);

    // Even if no orders, return filled time periods with zeros
    let dailyRevenueForEmpty: Array<{
      date: string;
      revenue: number;
      orders: number;
    }> = [];

    if (timeRange.period === "yearly") {
      dailyRevenueForEmpty = fillMonthlyRevenue(new Map(), startDate, endDate);
    } else if (timeRange.period === "daily") {
      dailyRevenueForEmpty = fillHours(new Map());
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
          current_period_takeaway_orders: 0,
          current_period_gst: 0,
          current_period_service_charge: 0,
          current_period_cash: 0,
          current_period_bank: 0,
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
      const figures = figuresOf(order);
      const revenue = figures.net;
      const subtotal = figures.subtotal;
      const gst = figures.gst;
      const serviceCharge = figures.service_charge;

      totalRevenue += revenue;
      totalSubtotal += subtotal;
      totalGst += gst;
      totalServiceCharge += serviceCharge;

      // Group revenue by time period using payment date
      const paymentDate = getPaymentDate(order);

      if (paymentDate) {
        const key = bucketOf(new Date(paymentDate));

        const existing = revenueMap.get(key) || { revenue: 0, orders: 0 };
        revenueMap.set(key, {
          revenue: existing.revenue + revenue,
          orders: existing.orders + 1,
        });
      }
    });

    // Fill in missing periods with zero revenue
    let dailyRevenue: Array<{ date: string; revenue: number; orders: number }>;

    if (timeRange.period === "yearly") {
      dailyRevenue = fillMonthlyRevenue(revenueMap, startDate, endDate);
    } else if (timeRange.period === "daily") {
      dailyRevenue = fillHours(revenueMap);
    } else {
      // Daily for "weekly", "monthly" and custom ranges
      dailyRevenue = fillDailyRevenue(revenueMap, startDate, endDate);
    }

    // Calculate current period revenue (today/this week/this month/this year)
    let currentPeriodRevenue = 0;
    let currentPeriodOrders = 0;
    let currentPeriodTakeaway = 0;
    let currentPeriodGst = 0;
    let currentPeriodServiceCharge = 0;
    let currentPeriodCash = 0;

    // For custom date ranges, current period is the same as the selected range
    if (timeRange.period && timeRange.period !== "custom") {
      // By business day the list already holds exactly the period's payments.
      const { startDate: currentStart, endDate: currentEnd } = getCurrentPeriodDateRange(timeRange);

      ordersList.forEach((order) => {
        const paymentDate = getPaymentDate(order);

        if (paymentDate) {
          const paymentDateTime = new Date(paymentDate);
          if (days || (paymentDateTime >= currentStart && paymentDateTime <= currentEnd)) {
            const figures = figuresOf(order);

            currentPeriodRevenue += figures.net;
            currentPeriodOrders += 1;
            if (order.kind === "takeaway") currentPeriodTakeaway += 1;
            currentPeriodGst += figures.gst;
            currentPeriodServiceCharge += figures.service_charge;
            currentPeriodCash += cashOf(order, figures.net);
          }
        }
      });
    } else {
      // For custom ranges, current period is the same as total
      currentPeriodRevenue = totalRevenue;
      currentPeriodOrders = ordersList.length;
      currentPeriodTakeaway = ordersList.filter((order) => order.kind === "takeaway").length;
      currentPeriodGst = totalGst;
      currentPeriodServiceCharge = totalServiceCharge;
      currentPeriodCash = ordersList.reduce((sum, order) => sum + cashOf(order, figuresOf(order).net), 0);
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
      current_period_takeaway_orders: currentPeriodTakeaway,
      current_period_gst: currentPeriodGst,
      current_period_service_charge: currentPeriodServiceCharge,
      current_period_cash: currentPeriodCash,
      // Everything that was not cash came through a bank app, so the two always add up to the revenue shown.
      current_period_bank: currentPeriodRevenue - currentPeriodCash,
    };

    return { success: true, analytics };
      },
      [`revenue-analytics-${businessId}${dayKey}-${JSON.stringify(timeRange)}`],
      { revalidate: 300, tags: [`revenue-analytics-${businessId}`] } // 5 minutes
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
  /** The best sellers among lines recorded as food, and among lines recorded as drinks (each from its own whole list). */
  best_sellers_food?: MenuItemAnalytics[];
  best_sellers_drink?: MenuItemAnalytics[];
  kind_record?: KindRecord;
  error?: string;
}> {
  try {
    const access = await requireAnalyticsAccess();
    if (!access.ok) return { success: false, error: access.error };
    const { businessId } = access;

    const getCachedStats = unstable_cache(
      async () => {
    const [ordersList, menuDishes, kindSince] = await Promise.all([
      fetchCompletedOrders(businessId, timeRange, await resolveDayWindow(businessId, timeRange)),
      readMenuDishes(businessId),
      readKindSince(businessId),
    ]);

    // What every dish sold, over all lines and over each kind's lines, in one pass.
    const sales = salesByKind(ordersList);
    const size = limit || DISH_RANKING_SIZE;

    // All keeps its rules (and Low performers is always built from it, so the filter never changes that list).
    const { best, low } = rankDishes(sales.all, menuDishes, size);

    const { startDate } = getDateRange(timeRange);
    const kind_record: KindRecord = {
      since: kindSince,
      covers_period: kindSince !== null && startDate >= new Date(kindSince),
    };

            return {
          success: true,
          best_sellers: best,
          worst_sellers: low,
          best_sellers_food: bestDishes(sales.food, size),
          best_sellers_drink: bestDishes(sales.drink, size),
          kind_record,
        };
      },
      [`menu-item-analytics-${businessId}${dayKey}-${JSON.stringify(timeRange)}-${limit || DISH_RANKING_SIZE}`],
      { revalidate: 300, tags: [`menu-item-analytics-${businessId}`] }
    );

    return await getCachedStats();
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
    const access = await requireAnalyticsAccess();
    if (!access.ok) return { success: false, error: access.error };
    const { businessId } = access;

    const getCachedStats = unstable_cache(
      async () => {
        const supabase = supabaseAdmin;
    // Today, by business day, is the open day: from the hour it opened until now.
    const days = await resolveDayWindow(businessId, timeRange);
    const { startDate, endDate } = days?.openDayOnly ? days : getCurrentPeriodDateRange(timeRange);

    // Aggregate by hour of creation in Postgres (db/local/041_peak_hours_real_orders.sql): real orders only, no practice
    // or empty ones. The hour is bucketed in the restaurant's time zone, not the server's.
    const { data: rows, error: rpcError } = await supabase.rpc("get_peak_hours", {
      p_business_id: businessId,
      p_start: startDate.toISOString(),
      p_end: endDate.toISOString(),
      p_tz: APP_TIME_ZONE,
    });

    if (rpcError) throw rpcError;

    // The function also returns a revenue column for the previous app version; nothing here shows it.
    const analytics: PeakHoursAnalytics[] = (
      (rows ?? []) as Array<{ hour: number; order_count: number }>
    ).map((row) => ({
      hour: Number(row.hour),
      order_count: Number(row.order_count),
    }));

            return { success: true, analytics };
      },
      [`peak-hours-analytics-${businessId}${dayKey}-${JSON.stringify(timeRange)}`],
      { revalidate: 300, tags: [`peak-hours-analytics-${businessId}`] }
    );

    return await getCachedStats();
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
  size: CombinationSize = DEFAULT_COMBINATION_SIZE,
): Promise<{
  success: boolean;
  combinations?: ItemCombinationAnalytics[];
  error?: string;
}> {
  try {
    const access = await requireAnalyticsAccess();
    if (!access.ok) return { success: false, error: access.error };
    const { businessId } = access;

    const limitValue = limit || 10;
    const getCachedStats = unstable_cache(
      async () => {
        const ordersList = await fetchCompletedOrders(businessId, timeRange, await resolveDayWindow(businessId, timeRange));
        // Dishes are counted once per order and per combination: see lib/analytics/combinations.ts.
        return { success: true, combinations: countCombinations(ordersList, size, limitValue) };
      },
      // The size is part of the key: a cached list of pairs must never be shown as triples.
      [`item-combinations-analytics-${businessId}${dayKey}-${JSON.stringify(timeRange)}-${limitValue}-${size}`],
      { revalidate: 300, tags: [`item-combinations-analytics-${businessId}`] }
    );

    return await getCachedStats();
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
