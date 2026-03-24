import {
  getItemCombinations,
  getMenuItemAnalytics,
  getPeakHoursAnalytics,
  getRevenueAnalytics,
} from "@/lib/actions/analytics/actions";
import { AnalyticsTimeRange } from "@/lib/types/order";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const timeRangeString = searchParams.get("timeRange");
    const limit = Number(searchParams.get("limit")) || 5;

    if (!timeRangeString) {
      return NextResponse.json(
        { success: false, error: "timeRange query parameter is required" },
        { status: 400 },
      );
    }

    const timeRange: AnalyticsTimeRange = JSON.parse(timeRangeString);

    if (!timeRange.period && (!timeRange.start_date || !timeRange.end_date)) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Either 'period' (daily/weekly/monthly/yearly) or 'start_date' and 'end_date' are required",
        },
        { status: 400 },
      );
    }

    const [revenue, menuItems, peakHours, combinations] = await Promise.all([
      getRevenueAnalytics(timeRange),
      getMenuItemAnalytics(timeRange, limit),
      getPeakHoursAnalytics(timeRange),
      getItemCombinations(timeRange, limit),
    ]);

    if (!revenue.success)
      return NextResponse.json(
        { success: false, error: revenue.error },
        { status: 400 },
      );
    if (!menuItems.success)
      return NextResponse.json(
        { success: false, error: menuItems.error },
        { status: 400 },
      );
    if (!peakHours.success)
      return NextResponse.json(
        { success: false, error: peakHours.error },
        { status: 400 },
      );
    if (!combinations.success)
      return NextResponse.json(
        { success: false, error: combinations.error },
        { status: 400 },
      );

    return NextResponse.json({
      success: true,
      revenue: revenue.analytics,
      menuItems: {
        best_sellers: menuItems.best_sellers || [],
        worst_sellers: menuItems.worst_sellers || [],
      },
      peakHours: peakHours.analytics || [],
      combinations: combinations.combinations || [],
    });
  } catch (error) {
    console.error("Dashboard analytics GET error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
