import { parseCombinationLimit, parseCombinationSize } from "@/lib/analytics/combinations";
import { loadDashboardAnalytics } from "@/lib/analytics/dashboard-data";
import { AnalyticsTimeRange } from "@/lib/types/order";
import { FORBIDDEN_MESSAGE } from "@/lib/auth/roles";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const timeRangeString = searchParams.get("timeRange");
    const limit = parseCombinationLimit(searchParams.get("limit"), 5);
    const size = parseCombinationSize(searchParams.get("size"));

    if (limit === null || size === null) {
      return NextResponse.json(
        { success: false, error: "limit must be a whole number from 1 to 50 and size must be 2 or 3" },
        { status: 400 },
      );
    }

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

    const result = await loadDashboardAnalytics(timeRange, limit, size);
    if (!result.success)
      return NextResponse.json(
        { success: false, error: result.error },
        { status: result.error === FORBIDDEN_MESSAGE ? 403 : 400 },
      );

    return NextResponse.json({ success: true, ...result.data });
  } catch (error) {
    console.error("Dashboard analytics GET error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
