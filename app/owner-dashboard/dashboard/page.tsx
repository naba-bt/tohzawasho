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
  Clock,
  DollarSign,
  Package2,
  ShoppingCart,
  TrendingUp,
} from "lucide-react";
import { useEffect, useState } from "react";

type TimePeriod = "today" | "this_week" | "this_month" | "custom";

export default function DashboardPage() {
  const [period, setPeriod] = useState<TimePeriod>("today");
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
  const [loading, setLoading] = useState(true);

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
    setLoading(true);
    try {
      // Build request body based on period type
      const requestBody:
        | { period: string }
        | { start_date: string; end_date: string } =
        period === "custom" && customStartDate && customEndDate
          ? {
              start_date: customStartDate,
              end_date: customEndDate,
            }
          : { period };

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
    } finally {
      setLoading(false);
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

  const getPeriodLabel = () => {
    if (period === "custom" && customStartDate && customEndDate) {
      return `${new Date(customStartDate).toLocaleDateString()} - ${new Date(customEndDate).toLocaleDateString()}`;
    }
    switch (period) {
      case "today":
        return "Last 7 Days";
      case "this_week":
        return "Last 7 Weeks";
      case "this_month":
        return "Last 12 Months";
      default:
        return "Custom Range";
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mx-auto"></div>
          <p className="mt-4 text-muted-foreground">Loading analytics...</p>
        </div>
      </div>
    );
  }

  // Show message when custom period is selected but dates aren't applied yet
  if (period === "custom" && (!customStartDate || !customEndDate)) {
    return (
      <div className="flex flex-col gap-4 p-4 pt-0">
        <div className="flex items-center justify-between">
          <h2 className="text-3xl font-bold tracking-tight">Dashboard</h2>
        </div>

        {/* Period Selector */}
        <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center">
          <Tabs
            value={period}
            onValueChange={(v) => setPeriod(v as TimePeriod)}
          >
            <TabsList>
              <TabsTrigger value="today">Last 7 Days</TabsTrigger>
              <TabsTrigger value="this_week">Last 7 Weeks</TabsTrigger>
              <TabsTrigger value="this_month">Last 12 Months</TabsTrigger>
              <TabsTrigger value="custom">Custom</TabsTrigger>
            </TabsList>
          </Tabs>

          {/* Custom Date Inputs */}
          <div className="flex gap-2 items-center">
            <input
              type="date"
              value={tempStartDate}
              onChange={(e) => setTempStartDate(e.target.value)}
              className="px-3 py-2 border rounded-md text-sm"
              placeholder="Start date"
            />
            <span className="text-sm text-muted-foreground">to</span>
            <input
              type="date"
              value={tempEndDate}
              onChange={(e) => setTempEndDate(e.target.value)}
              className="px-3 py-2 border rounded-md text-sm"
              placeholder="End date"
            />
            <button
              onClick={applyCustomDates}
              disabled={!tempStartDate || !tempEndDate}
              className="px-4 py-2 bg-primary text-primary-foreground rounded-md text-sm hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Apply
            </button>
          </div>
        </div>

        <div className="flex items-center justify-center min-h-[400px]">
          <div className="text-center">
            <p className="text-muted-foreground">
              Please select start and end dates, then click Apply to view
              analytics.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-4 pt-0">
      <div className="flex items-center justify-between">
        <h2 className="text-3xl font-bold tracking-tight">Dashboard</h2>
      </div>

      {/* Period Selector */}
      <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center">
        <Tabs value={period} onValueChange={(v) => setPeriod(v as TimePeriod)}>
          <TabsList>
            <TabsTrigger value="today">Last 7 Days</TabsTrigger>
            <TabsTrigger value="this_week">Last 7 Weeks</TabsTrigger>
            <TabsTrigger value="this_month">Last 12 Months</TabsTrigger>
            <TabsTrigger value="custom">Custom</TabsTrigger>
          </TabsList>
        </Tabs>

        {/* Custom Date Inputs */}
        {period === "custom" && (
          <div className="flex gap-2 items-center">
            <input
              type="date"
              value={tempStartDate}
              onChange={(e) => setTempStartDate(e.target.value)}
              className="px-3 py-2 border rounded-md text-sm"
              placeholder="Start date"
            />
            <span className="text-sm text-muted-foreground">to</span>
            <input
              type="date"
              value={tempEndDate}
              onChange={(e) => setTempEndDate(e.target.value)}
              className="px-3 py-2 border rounded-md text-sm"
              placeholder="End date"
            />
            <button
              onClick={applyCustomDates}
              disabled={!tempStartDate || !tempEndDate}
              className="px-4 py-2 bg-primary text-primary-foreground rounded-md text-sm hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Apply
            </button>
          </div>
        )}
      </div>

      {/* Revenue Overview Cards */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total Revenue</CardTitle>
            <DollarSign className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {formatCurrency(revenueData?.total_revenue || 0)}
            </div>
            <p className="text-xs text-muted-foreground">{getPeriodLabel()}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total Orders</CardTitle>
            <ShoppingCart className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {revenueData?.total_orders || 0}
            </div>
            <p className="text-xs text-muted-foreground">{getPeriodLabel()}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">
              Average Order Value
            </CardTitle>
            <TrendingUp className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {formatCurrency(revenueData?.average_order_value || 0)}
            </div>
            <p className="text-xs text-muted-foreground">Per order</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Tax Collected</CardTitle>
            <Package2 className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {formatCurrency(revenueData?.total_tax_collected || 0)}
            </div>
            <p className="text-xs text-muted-foreground">
              GST + Service Charge
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Revenue Trend Graph */}
      {revenueData?.daily_revenue && revenueData.daily_revenue.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>
              {period === "today"
                ? "Daily Revenue (Last 7 Days)"
                : period === "this_week"
                  ? "Weekly Revenue (Last 7 Weeks)"
                  : period === "this_month"
                    ? "Monthly Revenue (Last 12 Months)"
                    : "Revenue Trend"}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {/* Chart */}
              <div className="h-64 flex items-end justify-between gap-2">
                {revenueData.daily_revenue.map((item, index) => {
                  const maxRevenue = Math.max(
                    ...revenueData.daily_revenue!.map((d) => d.revenue),
                    1, // Prevent division by zero
                  );
                  const heightPercent =
                    maxRevenue > 0 ? (item.revenue / maxRevenue) * 100 : 0;

                  return (
                    <div
                      key={item.date}
                      className="flex-1 flex flex-col items-center gap-1 group"
                    >
                      {/* Bar */}
                      <div className="relative w-full flex flex-col items-center justify-end h-56">
                        {/* Tooltip on hover */}
                        <div className="absolute -top-16 left-1/2 transform -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity bg-popover text-popover-foreground px-3 py-2 rounded-md shadow-lg z-10 whitespace-nowrap">
                          <div className="text-xs font-semibold">
                            {formatCurrency(item.revenue)}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {item.orders} orders
                          </div>
                        </div>

                        {/* Vertical Bar */}
                        <div
                          className="w-full bg-primary rounded-t-md transition-all duration-500 ease-out hover:bg-primary/80 cursor-pointer min-h-[2px]"
                          style={{ height: `${heightPercent}%` }}
                        />
                      </div>

                      {/* X-axis Label */}
                      <div className="text-xs text-muted-foreground text-center w-full truncate">
                        {period === "this_month"
                          ? new Date(item.date).toLocaleDateString("en-US", {
                              month: "short",
                              year: "2-digit",
                            })
                          : period === "this_week"
                            ? new Date(item.date).toLocaleDateString("en-US", {
                                month: "short",
                                day: "numeric",
                              })
                            : new Date(item.date).toLocaleDateString("en-US", {
                                month: "short",
                                day: "numeric",
                              })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Y-axis Label */}
              <div className="flex items-center justify-between text-xs text-muted-foreground border-t pt-2">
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
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <TrendingUp className="h-5 w-5" />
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
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium">
                        {index + 1}. {item.item_name}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {item.total_quantity_sold} sold
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>{formatCurrency(item.total_revenue)}</span>
                      <span>{item.order_count} orders</span>
                    </div>
                    {index < (menuItemsData?.best_sellers.length || 0) - 1 && (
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
            <CardTitle className="flex items-center gap-2">
              <Clock className="h-5 w-5" />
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
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-medium">
                            {formatHour12(hourData.hour)} -{" "}
                            {formatHour12(hourData.hour + 1)}
                          </span>
                          <span className="text-muted-foreground">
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

      {/* Popular Combinations */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Package2 className="h-5 w-5" />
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
                      <p className="text-sm font-medium">
                        {combo.item1_name} + {combo.item2_name}
                      </p>
                      <div className="flex items-center gap-4 text-xs text-muted-foreground">
                        <span>{combo.combination_count} times ordered</span>
                        <span>{combo.percentage.toFixed(1)}% of orders</span>
                        <span>{formatCurrency(combo.total_revenue)}</span>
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
  );
}
