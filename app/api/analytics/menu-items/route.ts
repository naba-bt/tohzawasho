// app/api/analytics/menu-items/route.ts
import { getMenuItemAnalytics } from "@/lib/actions/analytics/actions";
import { AnalyticsTimeRange } from "@/lib/types/order";
import { NextRequest, NextResponse } from "next/server";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const timeRange: AnalyticsTimeRange = body;
    const limit = body.limit || 10;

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
        { status: 400 },
      );
    }

    return NextResponse.json({
      success: true,
      best_sellers: result.best_sellers,
      worst_sellers: result.worst_sellers,
    });
  } catch (error) {
    console.error("Menu items analytics POST error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
