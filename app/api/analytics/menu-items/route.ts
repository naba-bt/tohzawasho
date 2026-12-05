// app/api/analytics/menu-items/route.ts
import { getMenuItemAnalytics } from "@/lib/actions/analytics/actions";
import { AnalyticsTimeRange } from "@/lib/types/order";
import { FORBIDDEN_MESSAGE } from "@/lib/auth/roles";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const timeRangeString = searchParams.get("timeRange");
    const limit = Number(searchParams.get("limit")) || 10;

    if (!timeRangeString) {
      return NextResponse.json(
        { success: false, error: "timeRange query parameter is required" },
        { status: 400 },
      );
    }

    const timeRange: AnalyticsTimeRange = JSON.parse(timeRangeString);

    // Validate time range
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

    const result = await getMenuItemAnalytics(timeRange, limit);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: result.error === FORBIDDEN_MESSAGE ? 403 : 400 },
      );
    }

    return NextResponse.json({
      success: true,
      best_sellers: result.best_sellers,
      worst_sellers: result.worst_sellers,
      best_sellers_food: result.best_sellers_food,
      best_sellers_drink: result.best_sellers_drink,
      kind_record: result.kind_record,
    });
  } catch (error) {
    console.error("Menu items analytics GET error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
