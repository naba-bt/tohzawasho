// app/api/auth/complete-first-login/route.ts
import { completeFirstLogin } from "@/lib/auth/helpers";
import { requireFirstLoginOwner } from "@/lib/auth/first-login";
import { NextResponse } from "next/server";

export async function POST() {
  try {
    // The user comes from the session, not from the request body.
    const auth = await requireFirstLoginOwner();
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.error },
        { status: auth.status }
      );
    }

    const result = await completeFirstLogin(auth.userId);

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
