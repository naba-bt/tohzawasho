// lib/audit/csv.ts
// The CSV of the Activity log (docs/plans/audit-logging.md, sections 7 and 9.2). The one place that encodes it: callers pass rows,
// never text. Pure.
//
//   - FORMULAS. A spreadsheet runs a cell that starts with = + - @ tab or carriage return. Every TEXT cell that starts with one of
//     those gets a leading apostrophe, so staff-chosen names (a restaurant, an account, a dish) cannot run in the super admin's
//     spreadsheet. Numbers are written as numbers and are not prefixed (a negative amount stays -5).
//   - QUOTING. A cell with a comma, a double quote, CR or LF is quoted, and quotes are doubled (RFC 4180).
//   - ENCODING. UTF-8 with a byte-order mark, so a spreadsheet reads non-Latin text correctly. Lines end in CRLF.
//   - SAME PROJECTION AS THE PAGE. The export receives ActivityRow values from lib/audit/query.ts, which already holds the policy
//     (no IP outside the super admin's security projection, masked platform staff). It adds no field of its own beyond them.
import { changeLines, describeActor, describeEvent, detailLines, groupLabel, restaurantLabel, roleLabel, type DescribableRow } from "@/lib/audit/describe";
import type { ActivityRow } from "@/lib/audit/query";

export const CSV_BOM = "﻿";
export const CSV_COLUMNS = ["Time (UTC)", "Restaurant", "Done by", "Role", "Group", "What happened", "Result", "Details", "Request", "IP", "Device"] as const;
export const MAX_EXPORT_ROWS = 10_000;

export type Cell = string | number | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: Cell): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const csvLine = (cells: readonly Cell[]): string => cells.map(csvCell).join(",");

/** The whole file: BOM, the fixed header, then one line per row. */
export function toCsv(lines: readonly (readonly Cell[])[]): string {
  return CSV_BOM + [csvLine(CSV_COLUMNS), ...lines.map(csvLine)].join("\r\n") + "\r\n";
}

/** What `Details` holds: the before and after lines and the allowed facts, in one cell. */
function detailsText(row: DescribableRow): string {
  const parts = [
    ...changeLines(row).map((c) => (c.from === null ? `${c.field}: ${c.to}` : `${c.field}: ${c.from} -> ${c.to}`)),
    ...detailLines(row).map((d) => `${d.field}: ${d.value}`),
  ];
  return parts.join("; ");
}

export function activityCsvLine(row: ActivityRow): Cell[] {
  return [
    new Date(row.at).toISOString(),
    restaurantLabel(row),
    describeActor(row),
    roleLabel(row.actorRole),
    groupLabel(row.action),
    describeEvent({ ...row, outcome: "success" }),
    row.outcome,
    detailsText(row),
    row.requestId,
    row.ip,
    row.userAgent,
  ];
}

export const activityToCsv = (rows: readonly ActivityRow[]): string => toCsv(rows.map(activityCsvLine));

/** A fixed name with the date only: nothing the user typed. */
export const csvFileName = (now: Date = new Date()): string => `activity-${now.toISOString().slice(0, 10)}.csv`;

export const CSV_HEADERS = {
  "Content-Type": "text/csv; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;
