// app/api/order/[orderId]/route.ts
import { getOrder, updateOrder } from "@/lib/actions/order/actions";
import { UpdateOrderDTO } from "@/lib/types/order";
import { NextRequest, NextResponse } from "next/server";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ orderId: string }> },
) {
  try {
    const { orderId } = await params;

    const result = await getOrder(orderId);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: 404 },
      );
    }

    return NextResponse.json({
      success: true,
      order: result.order,
    });
  } catch (error) {
    console.error("Order GET error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ orderId: string }> },
) {
  try {
    const { orderId } = await params;
    const data: UpdateOrderDTO = await request.json();

    // Validate items if provided
    if (data.items) {
      if (data.items.length === 0) {
        return NextResponse.json(
          { success: false, error: "Items array cannot be empty" },
          { status: 400 },
        );
      }

      for (const item of data.items) {
        if (!item.menu_item_id || !item.size_id || !item.quantity) {
          return NextResponse.json(
            {
              success: false,
              error: "Each item must have menu_item_id, size_id, and quantity",
            },
            { status: 400 },
          );
        }

        if (item.quantity <= 0) {
          return NextResponse.json(
            { success: false, error: "Quantity must be greater than 0" },
            { status: 400 },
          );
        }
      }
    }

    const result = await updateOrder(orderId, data);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: 400 },
      );
    }

    return NextResponse.json({
      success: true,
      order: result.order,
    });
  } catch (error) {
    console.error("Order PATCH error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
