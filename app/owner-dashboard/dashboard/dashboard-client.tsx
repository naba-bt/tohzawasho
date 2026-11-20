// app/owner-dashboard/dashboard/page.tsx
"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { DashboardAnalytics } from "@/lib/analytics/dashboard-data";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import {
  ItemCombinationAnalytics,
  MenuItemAnalytics,
  PeakHoursAnalytics,
  RevenueAnalytics,
} from "@/lib/types/order";
import {
  Banknote,
  Clock,
  DollarSign,
  Package2,
  Receipt,
  ShoppingCart,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

type TimePeriod = "daily" | "weekly" | "monthly" | "yearly" | "custom";

// After a payment the order row changes a moment before the server finishes
// invalidating the analytics cache, so wait briefly before refetching.
const REALTIME_REFRESH_DELAY_MS = 800;

function RollingNumber({
  value,
  formatter,
  duration = 700,
}: {
  value: number;
  formatter: (value: number) => string;
  duration?: number;
}) {
  const [displayValue, setDisplayValue] = useState(value);
  const previousValueRef = useRef(value);

  useEffect(() => {
    const startValue = previousValueRef.current;
    const endValue = value;

    if (startValue === endValue) {
      setDisplayValue(endValue);
      return;
    }

    let frameId = 0;
    const startTime = performance.now();

    const animate = (now: number) => {
      const progress = Math.min((now - startTime) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = startValue + (endValue - startValue) * eased;
      setDisplayValue(next);

      if (progress < 1) {
        frameId = requestAnimationFrame(animate);
      } else {
        previousValueRef.current = endValue;
      }
    };

    frameId = requestAnimationFrame(animate);

    return () => cancelAnimationFrame(frameId);
  }, [value, duration]);

  return <>{formatter(displayValue)}</>;
}

export default function DashboardClient({
  businessId,
  initialData,
}: {
  businessId: string | null;
  /** Today's numbers, rendered on the server. Null makes the page fetch them. */
  initialData: DashboardAnalytics | null;
}) {
  const [period, setPeriod] = useState<TimePeriod>("daily");
  const [customStartDate, setCustomStartDate] = useState("");
  const [customEndDate, setCustomEndDate] = useState("");
  const [tempStartDate, setTempStartDate] = useState("");
  const [tempEndDate, setTempEndDate] = useState("");
  const [revenueData, setRevenueData] = useState<RevenueAnalytics | null>(
    initialData?.revenue ?? null,
  );
  const [menuItemsData, setMenuItemsData] = useState<{
    best_sellers: MenuItemAnalytics[];
    worst_sellers: MenuItemAnalytics[];
  } | null>(initialData?.menuItems ?? null);
  const [peakHoursData, setPeakHoursData] = useState<
    PeakHoursAnalytics[] | null
  >(initialData?.peakHours ?? null);
  const [combinationsData, setCombinationsData] = useState<
    ItemCombinationAnalytics[] | null
  >(initialData?.combinations ?? null);

  // The server already supplied the first period, so the first run of the effect
  // below only needs to fetch when it did not.
  const hasInitialData = useRef(initialData !== null);

  useEffect(() => {
    if (hasInitialData.current) {
      hasInitialData.current = false;
      return;
    }
    // Only fetch if period is not custom, or if custom and both dates are selected
    if (period !== "custom") {
      fetchAllAnalytics();
    } else if (customStartDate && customEndDate) {
      fetchAllAnalytics();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, customStartDate, customEndDate]);

  const applyCustomDates = () => {
    if (tempStartDate && tempEndDate) {
      setCustomStartDate(tempStartDate);
      setCustomEndDate(tempEndDate);
    }
  };

  const fetchAllAnalytics = async () => {
    try {
      // Build request body based on period type
      const requestBody:
        | { period: string; include_current: boolean }
        | { start_date: string; end_date: string } =
        period === "custom" && customStartDate && customEndDate
          ? {
              start_date: customStartDate,
              end_date: customEndDate,
            }
          : { period, include_current: true };

      const timeRangeParam = encodeURIComponent(JSON.stringify(requestBody));
      const limit = 5;

      const dashboard = await fetch(
        `/api/analytics/dashboard?timeRange=${timeRangeParam}&limit=${limit}`,
      ).then((r) => r.json());

      if (dashboard.success) {
        setRevenueData(dashboard.revenue);
        setMenuItemsData({
          best_sellers: dashboard.menuItems?.best_sellers || [],
          worst_sellers: dashboard.menuItems?.worst_sellers || [],
        });
        setPeakHoursData(dashboard.peakHours || []);
        setCombinationsData(dashboard.combinations || []);
      }
    } catch (error) {
      console.error("Error fetching analytics:", error);
    }
  };

  // Live updates. Timers and listeners outlive renders, so they refresh through
  // this ref and always use the period and dates currently selected (a copy of
  // fetchAllAnalytics captured on the first render would reload "today" over a
  // week or month view).
  const fetchRef = useRef<() => void>(() => {});
  useEffect(() => {
    fetchRef.current = fetchAllAnalytics;
  });

  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefresh = useCallback((delayMs: number) => {
    if (refreshTimerRef.current) return; // a refresh is already queued
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      fetchRef.current();
    }, delayMs);
  }, []);

  useEffect(
    () => () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    },
    [],
  );

  // Live updates via Supabase Realtime on the orders table, the same channel
  // the order page uses. It works on Vercel, where a payment and the SSE stream
  // below are handled by different serverless instances and never meet.
  useOrderRealtime({
    businessId,
    // A new order changes peak hours; a completed payment changes revenue.
    onInsert: () => scheduleRefresh(REALTIME_REFRESH_DELAY_MS),
    onUpdate: (order) => {
      if (order.payment_status === "completed") {
        scheduleRefresh(REALTIME_REFRESH_DELAY_MS);
      }
    },
  });

  // Live updates via SSE. The client list lives in server memory, so this only
  // reaches the dashboard when both requests hit the same process (for example
  // `next start` or a single server), not across Vercel instances.
  useEffect(() => {
    const evtSource = new EventSource("/api/analytics/dashboard/stream");
    evtSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data?.type === "analytics-updated") {
          scheduleRefresh(100);
        }
      } catch {
        // Ignore malformed events
      }
    };

    evtSource.onerror = () => {
      // Let the browser retry automatically (EventSource does built-in backoff)
    };

    return () => {
      evtSource.close();
    };
  }, [scheduleRefresh]);

  const formatCurrency = (amount: number) => {
    return (
      "Nu. " +
      new Intl.NumberFormat("en-IN", {
        style: "decimal",
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(amount)
    );
  };

  const formatHour12 = (hour: number) => {
    if (hour === 0) return "12 AM";
    if (hour === 12) return "12 PM";
    if (hour < 12) return `${hour} AM`;
    return `${hour - 12} PM`;
  };

  const formatWholeNumber = (value: number) =>
    new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(
      Math.round(value),
    );

  const getCurrentPeriodLabel = () => {
    if (period === "custom" && customStartDate && customEndDate) {
      return `${new Date(customStartDate).toLocaleDateString()} - ${new Date(customEndDate).toLocaleDateString()}`;
    }
    switch (period) {
      case "daily":
        return "Today";
      case "weekly":
        return "This Week";
      case "monthly":
        return "This Month";
      case "yearly":
        return "This Year";
      default:
        return "Custom Range";
    }
  };

  const showCustomDateMessage =
    period === "custom" && (!customStartDate || !customEndDate);

  return (
    <div className="flex flex-col gap-4 p-2 sm:p-4 pt-0">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl sm:text-3xl font-bold tracking-tight">
          Dashboard
        </h2>
      </div>

      {/* Period Selector */}
      <div className="flex flex-col gap-4 items-start">
        <Tabs
          value={period}
          onValueChange={(v) => setPeriod(v as TimePeriod)}
          className="w-full"
        >
          <TabsList className="w-full sm:w-auto grid grid-cols-3 sm:inline-flex">
            <TabsTrigger value="daily" className="text-xs sm:text-sm">
              Today
            </TabsTrigger>
            <TabsTrigger value="weekly" className="text-xs sm:text-sm">
              Week
            </TabsTrigger>
            <TabsTrigger value="monthly" className="text-xs sm:text-sm">
              Month
            </TabsTrigger>
            <TabsTrigger value="yearly" className="text-xs sm:text-sm">
              Year
            </TabsTrigger>
            <TabsTrigger value="custom" className="text-xs sm:text-sm">
              Custom
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {/* Custom Date Inputs */}
        {period === "custom" && (
          <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center w-full sm:w-auto">
            <input
              type="date"
              value={tempStartDate}
              onChange={(e) => setTempStartDate(e.target.value)}
              className="px-3 py-2 border rounded-md text-sm w-full sm:w-auto"
              placeholder="Start date"
            />
            <span className="text-sm text-muted-foreground text-center sm:text-left">
              to
            </span>
            <input
              type="date"
              value={tempEndDate}
              onChange={(e) => setTempEndDate(e.target.value)}
              className="px-3 py-2 border rounded-md text-sm w-full sm:w-auto"
              placeholder="End date"
            />
            <button
              onClick={applyCustomDates}
              disabled={!tempStartDate || !tempEndDate}
              className="px-4 py-2 bg-primary text-white rounded-md text-sm hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed w-full sm:w-auto"
            >
              Apply
            </button>
          </div>
        )}
      </div>

      {/* Show message when custom period is selected but dates aren't applied yet */}
      {showCustomDateMessage ? (
        <div className="flex items-center justify-center min-h-[400px]">
          <div className="text-center">
            <p className="text-muted-foreground">
              Please select start and end dates, then click Apply to view
              analytics.
            </p>
          </div>
        </div>
      ) : (
        <>
          {/* Revenue Overview Cards */}
          <div className="grid gap-3 sm:gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Total Revenue
                </CardTitle>
                <DollarSign className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-xl sm:text-2xl font-bold">
                  <RollingNumber
                    value={revenueData?.current_period_revenue || 0}
                    formatter={formatCurrency}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {getCurrentPeriodLabel()}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Total Orders
                </CardTitle>
                <ShoppingCart className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-xl sm:text-2xl font-bold">
                  <RollingNumber
                    value={revenueData?.current_period_orders || 0}
                    formatter={formatWholeNumber}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {getCurrentPeriodLabel()}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  GST Collected
                </CardTitle>
                <Receipt className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-xl sm:text-2xl font-bold">
                  <RollingNumber
                    value={revenueData?.current_period_gst || 0}
                    formatter={formatCurrency}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {getCurrentPeriodLabel()}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Service Charge
                </CardTitle>
                <Banknote className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-xl sm:text-2xl font-bold">
                  <RollingNumber
                    value={revenueData?.current_period_service_charge || 0}
                    formatter={formatCurrency}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {getCurrentPeriodLabel()}
                </p>
              </CardContent>
            </Card>
          </div>

          {/* Revenue Trend Graph */}
          {revenueData?.daily_revenue &&
          revenueData.daily_revenue.length > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base sm:text-lg">
                  {period === "daily"
                    ? "Revenue (Today)"
                    : period === "weekly"
                      ? "Revenue (This Week)"
                      : period === "monthly"
                        ? "Revenue (This Month)"
                        : period === "yearly"
                          ? "Revenue (This Year)"
                          : "Revenue Trend"}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {/* Chart */}
                  <div className="h-64 flex items-end justify-between gap-1 sm:gap-2 pt-16 overflow-x-auto">
                    {revenueData.daily_revenue &&
                    revenueData.daily_revenue.length > 0
                      ? [...revenueData.daily_revenue]
                          .sort(
                            (a, b) =>
                              new Date(a.date).getTime() -
                              new Date(b.date).getTime(),
                          )
                          .reverse()
                          .map((item) => {
                            const maxRevenue = Math.max(
                              ...revenueData.daily_revenue!.map(
                                (d) => d.revenue,
                              ),
                              1, // Prevent division by zero
                            );
                            const heightPercent =
                              maxRevenue > 0
                                ? (item.revenue / maxRevenue) * 100
                                : 0;

                            return (
                              <div
                                key={item.date}
                                className="flex-1 flex flex-col items-center gap-1 group"
                              >
                                {/* Bar */}
                                <div className="relative w-full min-w-[30px] sm:min-w-0 flex flex-col items-center justify-end h-48">
                                  {/* Tooltip on hover */}
                                  <div className="absolute top-2 left-1/2 transform -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity bg-popover text-popover-foreground px-3 py-2 rounded-md shadow-lg z-20 whitespace-nowrap pointer-events-none text-center">
                                    <div className="text-xs font-semibold mb-1">
                                      {formatCurrency(item.revenue)}
                                    </div>
                                    <div className="text-xs text-muted-foreground">
                                      {item.orders} order
                                      {item.orders !== 1 ? "s" : ""}
                                    </div>
                                  </div>

                                  {/* Vertical Bar */}
                                  <div
                                    className="w-full bg-primary rounded-t-md transition-all duration-500 ease-out hover:bg-primary/80 cursor-pointer min-h-[2px]"
                                    style={{ height: `${heightPercent}%` }}
                                  />
                                </div>

                                {/* X-axis Label */}
                                <div className="text-[10px] sm:text-xs text-muted-foreground text-center w-full truncate">
                                  {period === "yearly"
                                    ? new Date(item.date).toLocaleDateString(
                                        "en-US",
                                        { month: "short" },
                                      )
                                    : period === "daily"
                                      ? new Date(
                                          item.date,
                                        ).toLocaleTimeString("en-US", {
                                          hour: "numeric",
                                          hour12: true,
                                        })
                                      : new Date(item.date).toLocaleDateString(
                                          "en-US",
                                          {
                                            month: "short",
                                            day: "numeric",
                                          },
                                        )}
                                </div>
                              </div>
                            );
                          })
                      : null}
                  </div>

                  {/* Y-axis Label */}
                  <div className="flex items-center justify-between text-[10px] sm:text-xs text-muted-foreground border-t pt-2">
                    <span>Revenue (Nu.)</span>
                    <span className="font-medium">
                      Max:{" "}
                      {formatCurrency(
                        Math.max(
                          ...revenueData.daily_revenue.map((d) => d.revenue),
                        ),
                      )}
                    </span>
                  </div>
                </div>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader>
                <CardTitle>Revenue Trend</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">
                  No revenue data available for this period
                </p>
              </CardContent>
            </Card>
          )}

          {/* Best Sellers and Peak Hours */}
          <div className="grid gap-3 sm:gap-4 grid-cols-1 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                  <TrendingUp className="h-4 w-4 sm:h-5 sm:w-5" />
                  Top 10 Best Sellers
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {menuItemsData?.best_sellers.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-4">
                      No data available
                    </p>
                  ) : (
                    menuItemsData?.best_sellers.map((item, index) => (
                      <div key={item.menu_item_id} className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium truncate flex-1">
                            {index + 1}. {item.item_name}
                          </span>
                          <span className="text-sm text-muted-foreground whitespace-nowrap">
                            {item.total_quantity_sold} sold
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>{formatCurrency(item.total_revenue)}</span>
                          <span>{item.order_count} orders</span>
                        </div>
                        {index <
                          (menuItemsData?.best_sellers.length || 0) - 1 && (
                          <div className="border-b mt-2" />
                        )}
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                  <Clock className="h-4 w-4 sm:h-5 sm:w-5" />
                  Peak Hours
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  {!peakHoursData || peakHoursData.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-4">
                      No data available
                    </p>
                  ) : (
                    peakHoursData
                      .sort((a, b) => b.order_count - a.order_count)
                      .slice(0, 5)
                      .map((hourData) => {
                        const maxOrders = Math.max(
                          ...peakHoursData.map((h) => h.order_count),
                        );
                        const widthPercent =
                          (hourData.order_count / maxOrders) * 100;

                        return (
                          <div key={hourData.hour} className="space-y-1">
                            <div className="flex items-center justify-between text-sm gap-2">
                              <span className="font-medium whitespace-nowrap">
                                {formatHour12(hourData.hour)} -{" "}
                                {formatHour12(hourData.hour + 1)}
                              </span>
                              <span className="text-muted-foreground whitespace-nowrap">
                                {hourData.order_count} orders
                              </span>
                            </div>
                            <div className="h-2 bg-secondary rounded-full overflow-hidden">
                              <div
                                className="h-full bg-primary transition-all"
                                style={{ width: `${widthPercent}%` }}
                              />
                            </div>
                          </div>
                        );
                      })
                  )}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Worst Performers and Popular Combinations */}
          <div className="grid gap-3 sm:gap-4 grid-cols-1 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                  <TrendingDown className="h-4 w-4 sm:h-5 sm:w-5 text-destructive" />
                  Top 10 Low Performers
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {menuItemsData?.worst_sellers.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-4">
                      No data available
                    </p>
                  ) : (
                    menuItemsData?.worst_sellers.map((item, index) => (
                      <div key={item.menu_item_id} className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium truncate flex-1">
                            {index + 1}. {item.item_name}
                          </span>
                          <span className="text-sm text-muted-foreground whitespace-nowrap">
                            {item.total_quantity_sold} sold
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>{formatCurrency(item.total_revenue)}</span>
                          <span>{item.order_count} orders</span>
                        </div>
                        {index <
                          (menuItemsData?.worst_sellers.length || 0) - 1 && (
                          <div className="border-b mt-2" />
                        )}
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                  <Package2 className="h-4 w-4 sm:h-5 sm:w-5" />
                  Popular Item Combinations
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {!combinationsData || combinationsData.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-4">
                      No combination data available
                    </p>
                  ) : (
                    combinationsData.map((combo, index) => (
                      <div key={`${combo.item1_id}-${combo.item2_id}`}>
                        <div className="flex items-start justify-between">
                          <div className="space-y-1 flex-1">
                            <p className="text-sm font-medium break-words">
                              {combo.item1_name} + {combo.item2_name}
                            </p>
                            <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-4 text-xs text-muted-foreground">
                              <span className="whitespace-nowrap">
                                {combo.combination_count} times ordered
                              </span>
                              <span className="whitespace-nowrap">
                                {combo.percentage.toFixed(1)}% of orders
                              </span>
                              <span className="whitespace-nowrap">
                                {formatCurrency(combo.total_revenue)}
                              </span>
                            </div>
                          </div>
                        </div>
                        {index < combinationsData.length - 1 && (
                          <div className="border-b mt-4" />
                        )}
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
