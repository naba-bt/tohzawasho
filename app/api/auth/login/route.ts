// app/api/auth/login/route.ts
import { checkPassword, createSession } from "@/lib/auth/session";
import { PASSWORD_OFF_MESSAGE } from "@/lib/auth/password-policy";
import type { Role } from "@/lib/auth/permissions";
import {
  clearAttempts,
  clientIp,
  lockoutOf,
  recordAttempt,
} from "@/lib/auth/rate-limit";
import { recordLoginBlocked, recordLoginFailure, recordLoginSuccess } from "@/lib/audit/security";
import { landingPath } from "@/lib/auth/landing";
import { queryOne } from "@/lib/db";
import { loginSchema } from "@/lib/validations/auth/login";
import { NextRequest, NextResponse } from "next/server";
import { log, requestIdOf } from "@/lib/log";

interface LoginProfile {
  role: Role;
  status: "pending" | "approved" | "rejected";
  first_login: boolean;
  business_name: string;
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
    const lockouts = [await lockoutOf("login_ip", ip), await lockoutOf("login_account", accountKey)];
    const holding = lockouts.reduce((a, b) => (b && (!a || b.seconds > a.seconds) ? b : a), null);
    const retryAfter = holding?.seconds ?? 0;
    if (holding && retryAfter > 0) {
      // Audit: one event per observed lockout end, platform-only, no account looked up (plan 5.3). No attempt is recorded.
      recordLoginBlocked(request.headers, holding);
      return NextResponse.json(
        {
          success: false,
          error: "Too many failed sign-in attempts. Please try again later.",
          rateLimited: true,
        },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const checked = await checkPassword(email, password);
    // The right password for a role that has moved to Google: not a failed guess, so it is not counted against the
    // account, and it says what to do instead. Only someone who knew the password gets to see this.
    if (!checked.ok && checked.reason === "password_off") {
      recordLoginFailure(request.headers, { identifier: raw, subject: checked.subject, reason: "password_off", method: "password" });
      return NextResponse.json({ success: false, error: PASSWORD_OFF_MESSAGE, passwordOff: true }, { status: 403 });
    }
    const user = checked.ok ? checked.user : null;
    if (!user) {
      recordLoginFailure(request.headers, { identifier: raw, subject: checked.ok ? null : checked.subject, reason: "invalid", method: "password" });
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

      recordLoginFailure(request.headers, {
        identifier: raw,
        subject: checked.ok ? checked.subject : null,
        reason: profile.status === "pending" ? "pending" : profile.status === "rejected" ? "suspended" : "invalid_status",
        method: "password",
      });
      return NextResponse.json(
        { success: false, error: errorMessage, status: profile.status },
        { status: 403 }
      );
    }

    await createSession(user.id);
    if (checked.ok) recordLoginSuccess(request.headers, checked.subject, "password");

    return NextResponse.json({
      success: true,
      redirectUrl: landingPath(profile),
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
    log.error("login failed unexpectedly", { requestId: requestIdOf(request.headers), error });
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }
}
