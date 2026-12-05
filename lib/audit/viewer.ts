// lib/audit/viewer.ts
// The viewer of the audit log, from what a guard returned: the role, the restaurant (from the session, never a request) and the
// grants the role holds. The query and the screens both read the policy from this one value.
import { readGrants } from "@/lib/auth/grants";
import type { AuditViewer } from "@/lib/audit/policy";

export async function auditViewerFor(guard: { role: string; businessId: string }): Promise<AuditViewer> {
  const grants = await readGrants(guard.role, guard.businessId).catch(() => []);
  return { role: guard.role, businessId: guard.businessId || null, grants };
}
