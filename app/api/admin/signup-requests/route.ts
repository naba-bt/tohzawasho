// app/api/admin/signup-requests/route.ts - Approach 1: Auto-delete on rejection
import { extractStoragePath } from "@/lib/storage/local";
import { sendApprovalEmail, sendRejectionEmail } from "@/lib/email/service";
import { supabaseAdmin } from "@/lib/supabase/server";
import { requirePermissionForRoute } from "@/lib/auth/roles";
import { withTransaction } from "@/lib/db";
import { auditContextFrom } from "@/lib/audit/context";
import { recordAudit } from "@/lib/audit/record";
import { deleteFileFromSupabase } from "@/lib/supabase/storage";
import { NextRequest, NextResponse } from "next/server";

// Bucket-relative file path from a stored storage URL
function extractFilePathFromUrl(url: string): string | null {
  return extractStoragePath(url);
}

// Get pending signup requests
export async function GET() {
  try {
    const access = await requirePermissionForRoute("signup:review");
    if (!access.ok) return access.response;

    // Fetch pending signup requests
    const { data, error } = await supabaseAdmin
      .from("signup_requests")
      .select("*")
      .eq("status", "pending")
      .order("created_at", { ascending: false });

    if (error) {
      throw error;
    }

    return NextResponse.json({
      success: true,
      data: data || [],
    });
  } catch (error) {
    console.error("Get signup requests error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }
}

// Approve or reject signup request
export async function POST(request: NextRequest) {
  try {
    const access = await requirePermissionForRoute("signup:review");
    if (!access.ok) return access.response;

    // Parse request body
    const body = await request.json();
    const requestId = body.requestId as string;
    const status = body.status as "approved" | "rejected";
    const rejectionReason = body.rejectionReason as string | undefined;

    if (!requestId || !["approved", "rejected"].includes(status)) {
      return NextResponse.json(
        { success: false, error: "Invalid request data" },
        { status: 400 }
      );
    }

    // The database changes and the record of the decision are ONE transaction, with the request locked: a signup is approved or
    // rejected once, and the decision cannot be made without its record. (It used to be three separate requests: a failure between
    // them could leave a request marked approved with the owner still pending.) The file and the email are outside it, after the commit.
    const audit = await auditContextFrom(access);
    const outcome = await withTransaction(
      async (
        client,
      ): Promise<
        | { kind: "missing" }
        | { kind: "processed" }
        | { kind: "ok"; request: { user_id: string | null; email: string; business_name: string; business_license_url: string | null }; userDeleted: boolean }
      > => {
        const { rows } = await client.query<{ id: string; status: string; user_id: string | null; email: string; business_name: string; business_license_url: string | null }>(
          `SELECT id, status, user_id, email, business_name, business_license_url FROM public.signup_requests WHERE id = $1 FOR UPDATE`,
          [requestId],
        );
        const found = rows[0];
        if (!found) return { kind: "missing" };
        if (found.status !== "pending") return { kind: "processed" };

        await client.query(
          `UPDATE public.signup_requests SET status = $2, reviewed_at = now(), reviewed_by = $3, updated_at = now() WHERE id = $1`,
          [requestId, status, access.userId],
        );

        let userDeleted = false;
        if (status === "approved") {
          if (found.user_id) await client.query(`UPDATE public.user_profiles SET status = 'approved' WHERE id = $1`, [found.user_id]);
        } else if (found.user_id) {
          // APPROACH 1: always delete the user on rejection, so they can register again straight away.
          await client.query(`DELETE FROM public.users WHERE id = $1`, [found.user_id]);
          userDeleted = true;
        }

        await recordAudit(client, audit, {
          action: status === "approved" ? "signup.approve" : "signup.reject",
          target: { type: "signup_request", id: requestId, label: found.business_name },
          detail: {
            business_name: found.business_name,
            ...(status === "rejected" ? { reason: rejectionReason ?? "", user_deleted: userDeleted } : { user_deleted: false }),
          },
        });
        return { kind: "ok", request: found, userDeleted };
      },
    );
    if (outcome.kind === "missing") {
      return NextResponse.json({ success: false, error: "Signup request not found" }, { status: 404 });
    }
    if (outcome.kind === "processed") {
      return NextResponse.json({ success: false, error: "Request has already been processed" }, { status: 400 });
    }
    const signupRequest = outcome.request;
    const userDeleted = outcome.userDeleted;

    // After the commit: the licence file of a rejected request. A failure here leaves a stray file, not a wrong decision.
    if (status === "rejected" && signupRequest.business_license_url) {
      try {
        const filePath = extractFilePathFromUrl(signupRequest.business_license_url);
        if (filePath) await deleteFileFromSupabase("business-licenses", filePath);
      } catch (fileError) {
        console.error("The rejected request was recorded, but its licence file could not be deleted:", fileError);
      }
    }

    // Send email notification
    let emailResult;
    try {
      if (status === "approved") {
        emailResult = await sendApprovalEmail(
          signupRequest.email,
          signupRequest.business_name
        );
      } else if (status === "rejected") {
        emailResult = await sendRejectionEmail(
          signupRequest.email,
          signupRequest.business_name,
          rejectionReason
        );
      }

      // Log email result
      if (emailResult && !emailResult.success) {
        console.error("Failed to send notification email:", emailResult.error);
      } else if (emailResult && emailResult.success) {
        console.log(
          "✅ Notification email sent successfully to:",
          signupRequest.email
        );
      }
    } catch (emailError) {
      console.error("Email sending error:", emailError);
    }

    return NextResponse.json({
      success: true,
      message: `Request ${status} successfully`,
      emailSent: emailResult?.success || false,
      userDeleted,
      canReregisterImmediately: userDeleted,
    });
  } catch (error) {
    console.error("Process signup request error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }
}
