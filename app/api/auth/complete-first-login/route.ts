// app/api/auth/complete-first-login/route.ts
import { completeFirstLogin } from "@/lib/auth/helpers";
import { getSessionUser } from "@/lib/auth/session";
import { NextRequest, NextResponse } from "next/server";

export async function POST(_request: NextRequest) {
  try {
    // Only the signed-in user's own flag can be changed, never an id from the request body
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    const result = await completeFirstLogin(user.id);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: "First login completed successfully",
    });
  } catch (error) {
    console.error("Complete first login API error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }
}
