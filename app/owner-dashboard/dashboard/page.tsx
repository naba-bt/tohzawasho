// app/owner-dashboard/dashboard/page.tsx
"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import { useEffect, useState } from "react";

type TimePeriod = "daily" | "weekly" | "monthly" | "yearly" | "custom";

export default function DashboardPage() {
  const [period, setPeriod] = useState<TimePeriod>("daily");
  const [customStartDate, setCustomStartDate] = useState("");
  const [customEndDate, setCustomEndDate] = useState("");
  const [tempStartDate, setTempStartDate] = useState("");
  const [tempEndDate, setTempEndDate] = useState("");
  const [revenueData, setRevenueData] = useState<RevenueAnalytics | null>(null);
  const [menuItemsData, setMenuItemsData] = useState<{
    best_sellers: MenuItemAnalytics[];
    worst_sellers: MenuItemAnalytics[];
  } | null>(null);
  const [peakHoursData, setPeakHoursData] = useState<
    PeakHoursAnalytics[] | null
  >(null);
  const [combinationsData, setCombinationsData] = useState<
    ItemCombinationAnalytics[] | null
  >(null);

  useEffect(() => {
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

      // Fetch all analytics in parallel
      const [revenue, menuItems, peakHours, combinations] = await Promise.all([
        fetch("/api/analytics/revenue", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestBody),
        }).then((r) => r.json()),

        fetch("/api/analytics/menu-items", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...requestBody, limit: 5 }),
        }).then((r) => r.json()),

        fetch("/api/analytics/peak-hours", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestBody),
        }).then((r) => r.json()),

        fetch("/api/analytics/item-combinations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...requestBody, limit: 5 }),
        }).then((r) => r.json()),
      ]);

      if (revenue.success) setRevenueData(revenue.analytics);
      if (menuItems.success)
        setMenuItemsData({
          best_sellers: menuItems.best_sellers || [],
          worst_sellers: menuItems.worst_sellers || [],
        });
      if (peakHours.success) setPeakHoursData(peakHours.analytics || []);
      if (combinations.success)
        setCombinationsData(combinations.combinations || []);
    } catch (error) {
      console.error("Error fetching analytics:", error);
    }
  };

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

  const getWeekRange = (dateString: string) => {
    const date = new Date(dateString);
    // Get the day of the week (0 = Sunday, 1 = Monday, etc.)
    const dayOfWeek = date.getDay();
    // Calculate start of week (Sunday)
    const startOfWeek = new Date(date);
    startOfWeek.setDate(date.getDate() - dayOfWeek);
    // Calculate end of week (Saturday)
    const endOfWeek = new Date(startOfWeek);
    endOfWeek.setDate(startOfWeek.getDate() + 6);

    const startStr = startOfWeek.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
    const endStr = endOfWeek.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });

    return `${startStr} - ${endStr}`;
  };

  const getMonthRange = (dateString: string) => {
    const date = new Date(dateString);
    // Get the first day of the month
    const startOfMonth = new Date(date.getFullYear(), date.getMonth(), 1);
    // Get the last day of the month
    const endOfMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0);

    const startStr = startOfMonth.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
    const endStr = endOfMonth.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });

    return `${startStr} - ${endStr}`;
  };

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
              Daily
            </TabsTrigger>
            <TabsTrigger value="weekly" className="text-xs sm:text-sm">
              Weekly
            </TabsTrigger>
            <TabsTrigger value="monthly" className="text-xs sm:text-sm">
              Monthly
            </TabsTrigger>
            <TabsTrigger value="yearly" className="text-xs sm:text-sm">
              Yearly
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
                  {formatCurrency(revenueData?.current_period_revenue || 0)}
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
                  {revenueData?.current_period_orders || 0}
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
                  {formatCurrency(revenueData?.current_period_gst || 0)}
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
                  {formatCurrency(
                    revenueData?.current_period_service_charge || 0,
                  )}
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
                    ? "Daily Revenue (Last 30 Days)"
                    : period === "weekly"
                      ? "Weekly Revenue (Last 12 Weeks)"
                      : period === "monthly"
                        ? "Monthly Revenue (Last 12 Months)"
                        : period === "yearly"
                          ? "Yearly Revenue (Last 5 Years)"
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
                                    ? new Date(item.date).getFullYear()
                                    : period === "monthly"
                                      ? getMonthRange(item.date)
                                      : period === "weekly"
                                        ? getWeekRange(item.date)
                                        : new Date(
                                            item.date,
                                          ).toLocaleDateString("en-US", {
                                            month: "short",
                                            day: "numeric",
                                          })}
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
                  Top 5 Best Sellers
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
                  Top 5 Low Performers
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
