// lib/audit/context.ts
// Who is doing this, and from where: built ONCE per request, after the permission check and before any transaction opens
// (docs/plans/audit-logging.md, section 7). Services that write an audit row take the result as a required argument, so a
// caller cannot forget it; request metadata is read here because a service has no request.
import { headers } from "next/headers";
import { getCurrentUserContext } from "@/lib/auth/business";
import { clientIp } from "@/lib/auth/rate-limit";
import { REQUEST_ID_HEADER } from "@/lib/audit/request-id";
import type { AuditContext } from "@/lib/audit/envelope";

export { systemAuditContext } from "@/lib/audit/envelope";
export type { AuditContext } from "@/lib/audit/envelope";

/**
 * `guard` is what requirePermission returned on success. The label comes from the user context the guard already
 * resolved (memoised for the request, so this adds no query); `headers()` is only available inside a request, so outside
 * one (a script) the request fields are simply null rather than an error.
 */
export async function auditContextFrom(guard: { userId: string; role: string; businessId: string }): Promise<AuditContext> {
  const user = await getCurrentUserContext().catch(() => null);
  let requestId: string | null = null;
  let ip: string | null = null;
  let userAgent: string | null = null;
  try {
    const h = await headers();
    requestId = h.get(REQUEST_ID_HEADER);
    ip = clientIp(h);
    userAgent = h.get("user-agent");
  } catch {
    // not in a request
  }
  return {
    actorId: guard.userId,
    actorRole: guard.role,
    actorLabel: user && user.userId === guard.userId ? (user.label ?? null) : null,
    // A platform guard has no restaurant (""): an event about one passes it as `businessId` on the event itself.
    businessId: guard.businessId || null,
    requestId,
    ip,
    userAgent,
  };
}

/**
 * For the few self-service entry points that have no permission guard (a person changing their OWN profile or password): the
 * context of whoever is signed in, from the same memoised user context a guard uses. Null when nobody is. The restaurant is
 * the person's own, never from the request.
 */
export async function auditContextForCurrentUser(): Promise<AuditContext | null> {
  const user = await getCurrentUserContext().catch(() => null);
  if (!user) return null;
  return auditContextFrom({ userId: user.userId, role: user.role ?? "", businessId: user.businessId ?? "" });
}
