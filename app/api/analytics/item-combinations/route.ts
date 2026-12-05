// app/api/analytics/item-combinations/route.ts
import { parseCombinationLimit, parseCombinationSize } from "@/lib/analytics/combinations";
import { getItemCombinations } from "@/lib/actions/analytics/actions";
import { AnalyticsTimeRange } from "@/lib/types/order";
import { FORBIDDEN_MESSAGE } from "@/lib/auth/roles";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const timeRangeString = searchParams.get("timeRange");
    const limit = parseCombinationLimit(searchParams.get("limit"), 10);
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

    const result = await getItemCombinations(timeRange, limit, size);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: result.error === FORBIDDEN_MESSAGE ? 403 : 400 },
      );
    }

    return NextResponse.json({
      success: true,
      combinations: result.combinations,
      combinationSize: size,
      message: `Found ${result.combinations?.length || 0} popular combinations`,
    });
  } catch (error) {
    console.error("Item combinations analytics GET error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
