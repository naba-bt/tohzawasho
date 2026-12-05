// lib/audit/policy.ts
// Who may see what of the audit log, as pure functions over the registry (docs/plans/audit-logging.md, section 8). The query
// (lib/audit/query.ts) enforces it on the rows; the screens use it to show only what the server would allow. No database.
import { canWith, isDelegationEnabled, isRole, ROLE_SCOPE, type Permission } from "@/lib/auth/permissions";
import { actionsOf, eventDef, type AuditCategory } from "@/lib/audit/events";

export interface AuditViewer {
  role: string;
  /** The viewer's own restaurant, from the session. Required for a restaurant role. */
  businessId: string | null;
  /** Permissions granted to the viewer's role (defaults are checked separately). Ignored while delegation is off. */
  grants: readonly string[];
}

/** The registered actions this viewer may see in one category (the viewer policy, plan section 8, points 3 and 4). */
export function visibleActions(viewer: AuditViewer, category: AuditCategory): string[] {
  if (!isRole(viewer.role)) return [];
  const role = viewer.role;
  const grants = isDelegationEnabled() ? viewer.grants : [];
  if (category === "audit") {
    if (role === "super-admin" || role === "restaurant-owner") return actionsOf("audit");
    if (role === "platform-admin") return actionsOf("audit").filter((a) => eventDef(a)?.platformAdmin === true);
    if (role === "restaurant-admin") {
      return actionsOf("audit").filter((a) => {
        const need = eventDef(a)?.adminSeeWith;
        return need !== undefined && canWith(role, need, grants);
      });
    }
    return [];
  }
  if (role === "super-admin") return actionsOf("security");
  if (role === "restaurant-owner") return actionsOf("security").filter((a) => eventDef(a)?.ownerSecurity === true);
  return [];
}

/** Which categories the viewer's page and security permissions open at all. */
export function authorizedCategories(viewer: AuditViewer): AuditCategory[] {
  if (!isRole(viewer.role)) return [];
  const platform = ROLE_SCOPE[viewer.role] === "platform";
  const grants = isDelegationEnabled() ? viewer.grants : [];
  const auditPermission: Permission = platform ? "platform:audit.view" : "audit:view";
  const securityPermission: Permission = platform ? "platform:security-log.view" : "access-log:view";
  const out: AuditCategory[] = [];
  if (canWith(viewer.role, auditPermission, grants)) out.push("audit");
  if (canWith(viewer.role, securityPermission, grants)) out.push("security");
  return out;
}
