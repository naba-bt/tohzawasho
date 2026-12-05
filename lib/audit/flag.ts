// lib/audit/flag.ts
// AUDIT_LOG_UI_ENABLED decides which world an admin sees (docs/plans/audit-logging.md, 9.1). Off: the Activity routes are not
// found, their nav items are absent and the older account history stays exactly as it is. On: Activity is available and the
// old super admin route redirects to it. Read on the server only; a client component receives it as a prop.
export function isAuditUiEnabled(): boolean {
  return process.env.AUDIT_LOG_UI_ENABLED === "true";
}
