// app/api/auth/login/route.ts
import { authenticate, createSession } from "@/lib/auth/session";
import {
  clearAttempts,
  clientIp,
  recordAttempt,
  retryAfterSeconds,
} from "@/lib/auth/rate-limit";
import { queryOne } from "@/lib/db";
import { loginSchema } from "@/lib/validations/auth/login";
import { NextRequest, NextResponse } from "next/server";

interface LoginProfile {
  role: "super-admin" | "restaurant-owner" | "waiter" | "kitchen" | "bar";
  status: "pending" | "approved" | "rejected";
  first_login: boolean;
  business_name: string;
}

function redirectFor(profile: LoginProfile): string {
  if (profile.first_login) return "/information-setup";
  if (profile.role === "super-admin") return "/super-admin-dashboard/dashboard";
  if (profile.role === "restaurant-owner") return "/owner-dashboard"; // Orders while open, else the Dashboard
  return "/owner-dashboard/order"; // waiter, kitchen, bar
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { emailOrPhone, password } = body;

    const validationResult = loginSchema.safeParse({ emailOrPhone, password });
    if (!validationResult.success) {
      return NextResponse.json(
        {
          success: false,
          errors: validationResult.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    // Staff log in with a username; it maps to an internal email.
    const raw = emailOrPhone.trim();
    const email = raw.includes("@") ? raw : `${raw.toLowerCase()}@tzs.internal`;

    // Throttle guessing: both the client IP and the account are limited, and the check runs
    // before the password is looked at, so a locked account refuses even the right password.
    const ip = clientIp(request.headers);
    const accountKey = email.toLowerCase();
    const retryAfter = Math.max(
      await retryAfterSeconds("login_ip", ip),
      await retryAfterSeconds("login_account", accountKey)
    );
    if (retryAfter > 0) {
      return NextResponse.json(
        {
          success: false,
          error: "Too many failed sign-in attempts. Please try again later.",
          rateLimited: true,
        },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const user = await authenticate(email, password);
    if (!user) {
      await recordAttempt("login_ip", ip);
      await recordAttempt("login_account", accountKey);
      return NextResponse.json(
        { success: false, error: "Invalid username / email or password" },
        { status: 401 }
      );
    }
    await clearAttempts("login_account", accountKey);

    const profile = await queryOne<LoginProfile>(
      "SELECT role, status, first_login, business_name FROM user_profiles WHERE id = $1",
      [user.id]
    );

    if (!profile) {
      return NextResponse.json(
        { success: false, error: "Failed to fetch user profile" },
        { status: 500 }
      );
    }

    if (profile.status !== "approved") {
      let errorMessage: string;
      switch (profile.status) {
        case "pending":
          errorMessage =
            "Your account is pending approval. Please wait for admin approval.";
          break;
        case "rejected":
          // Suspended restaurants keep the rejected status
          errorMessage =
            profile.role === "restaurant-owner"
              ? "Your restaurant account has been suspended. Please contact support for assistance."
              : "Your account application has been rejected. Please contact support for more information.";
          break;
        default:
          errorMessage =
            "Your account status is invalid. Please contact support.";
          break;
      }

      return NextResponse.json(
        { success: false, error: errorMessage, status: profile.status },
        { status: 403 }
      );
    }

    await createSession(user.id);

    return NextResponse.json({
      success: true,
      redirectUrl: redirectFor(profile),
      user: {
        id: user.id,
        email: user.email,
        role: profile.role,
        status: profile.status,
        first_login: profile.first_login,
        business_name: profile.business_name,
      },
    });
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }
}
