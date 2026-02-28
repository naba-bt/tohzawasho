// app/api/order/complete-payment/route.ts
import { completePayment } from "@/lib/actions/order/actions";
import { NextRequest, NextResponse } from "next/server";

export async function POST(request: NextRequest) {
  try {
    const data = await request.json();

    if (!data.order_id) {
      return NextResponse.json(
        { success: false, error: "order_id is required" },
        { status: 400 },
      );
    }

    const result = await completePayment(data.order_id);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: 400 },
      );
    }

    return NextResponse.json({
      success: true,
      order: result.order,
      message: "Payment completed successfully",
    });
  } catch (error) {
    console.error("Complete payment POST error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
