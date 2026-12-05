// app/api/analytics/peak-hours/route.ts
import { getPeakHoursAnalytics } from "@/lib/actions/analytics/actions";
import { AnalyticsTimeRange } from "@/lib/types/order";
import { FORBIDDEN_MESSAGE } from "@/lib/auth/roles";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const timeRangeString = searchParams.get("timeRange");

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

    const result = await getPeakHoursAnalytics(timeRange);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: result.error === FORBIDDEN_MESSAGE ? 403 : 400 },
      );
    }

    return NextResponse.json({
      success: true,
      analytics: result.analytics,
    });
  } catch (error) {
    console.error("Peak hours analytics GET error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
