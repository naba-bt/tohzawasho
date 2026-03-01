// app/api/order/update-item-status/route.ts
import { updateItemStatus } from "@/lib/actions/order/actions";
import { UpdateItemStatusDTO } from "@/lib/types/order";
import { NextRequest, NextResponse } from "next/server";

export async function PATCH(request: NextRequest) {
  try {
    const data: UpdateItemStatusDTO = await request.json();

    // Validate required fields
    if (!data.order_id || !data.menu_item_id || !data.size_id || !data.status) {
      return NextResponse.json(
        {
          success: false,
          error: "order_id, menu_item_id, size_id, and status are required",
        },
        { status: 400 },
      );
    }

    // Validate status value
    const validStatuses = ["pending", "preparing", "served"];
    if (!validStatuses.includes(data.status)) {
      return NextResponse.json(
        {
          success: false,
          error: "status must be one of: pending, preparing, served",
        },
        { status: 400 },
      );
    }

    const result = await updateItemStatus(data);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: 400 },
      );
    }

    return NextResponse.json({
      success: true,
      order: result.order,
      message: `Item status updated to ${data.status}`,
    });
  } catch (error) {
    console.error("Update item status PATCH error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
