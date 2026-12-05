// app/api/admin/activity/export/route.ts
// The Activity CSV (docs/plans/audit-logging.md, 9.2). Super admin only. POST, so a link or a prefetch cannot trigger it: the
// export writes its own `audit.export` record BEFORE the file is returned (lib/audit/export.ts), and no record means no file.
import { NextResponse } from "next/server";
import { requirePermissionForRoute } from "@/lib/auth/roles";
import { isAuditUiEnabled } from "@/lib/audit/flag";
import { parseActivityQuery } from "@/lib/audit/activity-query";
import { auditContextFrom } from "@/lib/audit/context";
import { CSV_HEADERS, csvFileName } from "@/lib/audit/csv";
import { exportActivity } from "@/lib/audit/export";
import { auditViewerFor } from "@/lib/audit/viewer";

export async function POST(request: Request) {
  const guard = await requirePermissionForRoute("platform:audit.view");
  if (!guard.ok) return guard.response;
  if (!isAuditUiEnabled()) return NextResponse.json({ success: false, error: "Not found" }, { status: 404 });

  try {
    const form = await request.formData();
    const params: Record<string, string> = {};
    for (const [key, value] of form.entries()) if (typeof value === "string") params[key] = value;
    const viewer = await auditViewerFor(guard);
    const query = parseActivityQuery({ ...params, from: params.from ?? "", to: params.to ?? "" }, viewer);
    const result = await exportActivity(await auditContextFrom(guard), viewer, {
      category: query.tab === "security" ? "security" : "audit",
      where: query.where,
      by: query.by,
      group: query.group,
      outcome: query.outcome,
      from: query.from,
      to: query.to,
    });
    if (!result.ok) {
      const forbidden = result.error === "forbidden";
      return NextResponse.json(
        { success: false, error: forbidden ? "Access denied" : "Choose a date range to export" },
        { status: forbidden ? 403 : 400 },
      );
    }
    return new NextResponse(result.csv, {
      status: 200,
      headers: {
        ...CSV_HEADERS,
        "Content-Disposition": `attachment; filename="${csvFileName()}"`,
        "X-Export-Rows": String(result.rows),
        "X-Export-Capped": result.capped ? "true" : "false",
      },
    });
  } catch (error) {
    console.error("Error exporting the activity log:", error);
    return NextResponse.json({ success: false, error: "Could not export" }, { status: 500 });
  }
}
