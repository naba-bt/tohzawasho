// app/api/auth/login/route.ts
import { checkPassword, createSession } from "@/lib/auth/session";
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
import { STAFF_REFUSAL_MESSAGES } from "@/lib/plans/messages";
import { staffRefusal } from "@/lib/plans/subscription";
import { loginSchema } from "@/lib/validations/auth/login";
import { NextRequest, NextResponse } from "next/server";
import { log, requestIdOf } from "@/lib/log";

interface LoginProfile {
  role: Role;
  status: "pending" | "approved" | "rejected";
  first_login: boolean;
  business_name: string;
  employer_business_id: string | null;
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

    // A role that has moved to Google is answered exactly like a wrong password, and counted like one: a different
    // answer for "right password, wrong way in" would tell a list of stolen passwords which of them are correct.
    // (The login page offers Continue with Google next to the form, which is where those people go.)
    const checked = await checkPassword(email, password);
    const user = checked.ok ? checked.user : null;
    if (!user) {
      // The audit row keeps the real reason (a correct password for a role that is switched off); the answer to the caller does not.
      recordLoginFailure(request.headers, { identifier: raw, subject: checked.ok ? null : checked.subject, reason: checked.ok ? "invalid" : checked.reason, method: "password" });
      await recordAttempt("login_ip", ip);
      await recordAttempt("login_account", accountKey);
      return NextResponse.json(
        { success: false, error: "Invalid username / email or password" },
        { status: 401 }
      );
    }
    await clearAttempts("login_account", accountKey);

    const profile = await queryOne<LoginProfile>(
      "SELECT role, status, first_login, business_name, employer_business_id FROM user_profiles WHERE id = $1",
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

    // Staff accounts are kept when their restaurant's plan stops including them, but cannot sign in until it does again.
    const planRefused = await staffRefusal(profile.role, profile.employer_business_id);
    if (planRefused) {
      recordLoginFailure(request.headers, { identifier: raw, subject: checked.ok ? checked.subject : null, reason: planRefused, method: "password" });
      return NextResponse.json({ success: false, error: STAFF_REFUSAL_MESSAGES[planRefused] }, { status: 403 });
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
