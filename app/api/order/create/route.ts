// app/api/order/create/route.ts
import { createOrder } from "@/lib/actions/order/actions";
import { CreateOrderDTO } from "@/lib/types/order";
import { NextRequest, NextResponse } from "next/server";

export async function POST(request: NextRequest) {
  try {
    const data: CreateOrderDTO = await request.json();

    // Validate required fields
    if (!data.table_id || !data.items || data.items.length === 0) {
      return NextResponse.json(
        { success: false, error: "table_id and items are required" },
        { status: 400 },
      );
    }

    // Validate each item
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

    const result = await createOrder(data);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: 400 },
      );
    }

    return NextResponse.json(
      {
        success: true,
        order: result.order,
      },
      { status: 201 },
    );
  } catch (error) {
    console.error("Order create POST error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
