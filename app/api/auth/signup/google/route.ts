// app/api/auth/signup/google/route.ts
// A new restaurant signs up with Google: the form (no password) is saved as a DRAFT here, the browser gets a secret
// cookie that only it holds, and the answer says where to go next (the Google start route). The account is made only
// when Google confirms the same e-mail (lib/auth/signup-drafts.ts); nothing here creates a user.
import { NextRequest, NextResponse } from "next/server";
import { clientIp, recordAttempt, retryAfterSeconds } from "@/lib/auth/rate-limit";
import { isSameOrigin } from "@/lib/auth/origin";
import { normalizeEmail } from "@/lib/auth/invites";
import { createSignupDraft, DRAFT_COOKIE, DRAFT_COOKIE_PATH, DRAFT_MINUTES, draftCookieValue, googleSignupAvailable } from "@/lib/auth/signup-drafts";
import { generateUniqueFileName, uploadFileWithServiceRole, validateBusinessLicenseFile } from "@/lib/supabase/storage";

const fail = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });

export async function POST(request: NextRequest) {
  try {
    if (!isSameOrigin(request)) return fail("Request not allowed", 403);
    if (!googleSignupAvailable()) return fail("Signing up with Google is not available right now", 404);

    const ip = clientIp(request.headers);
    if ((await retryAfterSeconds("google_start_ip", ip)) > 0) return fail("Too many attempts. Please wait a few minutes and try again.", 429);
    await recordAttempt("google_start_ip", ip);

    const form = await request.formData();
    const businessName = String(form.get("businessName") ?? "").trim();
    const email = String(form.get("email") ?? "").trim();
    const phoneNumber = String(form.get("phoneNumber") ?? "").trim();
    const licenseFile = form.get("licenseFile");
    if (!businessName || businessName.length > 200) return fail("Business name is required");
    if (!phoneNumber || phoneNumber.length > 40) return fail("Phone number is required");
    if (!(licenseFile instanceof File) || licenseFile.size === 0) return fail("Business license file is required");

    const checked = validateBusinessLicenseFile(licenseFile);
    if (!checked.valid) return fail(checked.error ?? "Invalid license file");

    // Cheap checks first, so a bad address does not leave an uploaded file behind.
    if (!normalizeEmail(email)) return fail("Enter a valid email address");

    const upload = await uploadFileWithServiceRole(licenseFile, "business-licenses", "", generateUniqueFileName(licenseFile.name, businessName));
    if (!upload.success) {
      console.error("Upload error:", upload.error);
      return fail(upload.error || "Failed to upload license file", 500);
    }
    const draft = await createSignupDraft({ businessName, email, phoneNumber, businessLicenseUrl: upload.url ?? null });
    if ("error" in draft) return fail(draft.error);

    const response = NextResponse.json({ success: true, next: `/api/auth/google/start?signup=${draft.id}` });
    response.cookies.set(DRAFT_COOKIE, draftCookieValue(draft.id, draft.secret), {
      httpOnly: true,
      sameSite: "lax", // the callback is a top-level GET from Google, which a lax cookie accompanies
      secure: process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false",
      path: DRAFT_COOKIE_PATH,
      maxAge: DRAFT_MINUTES * 60,
    });
    return response;
  } catch (error) {
    console.error("Google signup API error:", error);
    return fail("Internal server error", 500);
  }
}
