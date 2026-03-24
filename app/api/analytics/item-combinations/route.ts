// app/api/analytics/item-combinations/route.ts
import { getItemCombinations } from "@/lib/actions/analytics/actions";
import { AnalyticsTimeRange } from "@/lib/types/order";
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

    const result = await getItemCombinations(timeRange, limit);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: 400 },
      );
    }

    return NextResponse.json({
      success: true,
      combinations: result.combinations,
      message: `Found ${result.combinations?.length || 0} popular item combinations`,
    });
  } catch (error) {
    console.error("Item combinations analytics GET error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
