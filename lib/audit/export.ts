// lib/audit/export.ts
// The CSV export (docs/plans/audit-logging.md, 9.2): the same query and projection as the page, capped, and FAIL-CLOSED. The
// `audit.export` event is committed BEFORE the file is returned, so an export cannot happen without its record. The event means
// "an export was prepared", not that the client received it.
import { pool } from "@/lib/db";
import { activityToCsv, MAX_EXPORT_ROWS } from "@/lib/audit/csv";
import { recordAudit } from "@/lib/audit/record";
import { listAuditEvents, type ActivityFilters, type ActivityRow, type AuditViewer } from "@/lib/audit/query";
import type { AuditContext } from "@/lib/audit/envelope";

export type ExportResult =
  | { ok: true; csv: string; rows: number; capped: boolean }
  | { ok: false; error: "forbidden" | "range_required" };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Only the super admin exports. The check is on the role itself, because a delegated platform admin holds audit view too. */
export async function exportActivity(ctx: AuditContext, viewer: AuditViewer, filters: ActivityFilters): Promise<ExportResult> {
  if (viewer.role !== "super-admin") return { ok: false, error: "forbidden" };
  if (!filters.from || !filters.to || !DAY.test(filters.from) || !DAY.test(filters.to)) return { ok: false, error: "range_required" };

  const rows: ActivityRow[] = [];
  let cursor: string | undefined;
  let capped = false;
  for (;;) {
    const page = await listAuditEvents(viewer, { ...filters, cursor, pageSize: 1000 }, { maxPageSize: 1000 });
    if (!page.ok) return { ok: false, error: "forbidden" };
    for (const row of page.rows) {
      if (rows.length >= MAX_EXPORT_ROWS) {
        capped = true; // there was at least one more row than the cap allows
        break;
      }
      rows.push(row);
    }
    if (capped) break;
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }

  // Throws on failure: no record, no file.
  await recordAudit(pool, ctx, {
    action: "audit.export",
    detail: { rows: rows.length, group: filters.group ?? "", from: filters.from, to: filters.to, where: filters.where ?? "all" },
  });
  return { ok: true, csv: activityToCsv(rows), rows: rows.length, capped };
}
