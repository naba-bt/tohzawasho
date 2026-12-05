// lib/audit/security.ts
// Security events: sign-ins, refusals, sign-outs, password resets (docs/plans/audit-logging.md, 5.3). These are
// OBSERVATIONS of what happened to an account, so unless the event itself changes an account (a reset, a link, an accepted
// invitation: those write in their own transaction) they are best effort and never change the outcome of the request.
//
// What they carry that audit events do not: the client IP and user agent (the envelope keeps them only for `security` rows).
// What they must never carry: the password or anything typed into the sign-in box. A failed sign-in names the account only
// when the identifier matches one; otherwise the identifier is reduced to 8 hex characters of its SHA-256 and the row is
// flagged `unknown`, because people paste passwords into the username box (plan 6, rule 2).
import { keyedHash } from "@/lib/audit/hash";
import { headers } from "next/headers";
import { query } from "@/lib/db";
import type { AuditContext } from "@/lib/audit/envelope";
import { derivedEventId, minuteBucket, recordAuditAfter } from "@/lib/audit/record";
import { REQUEST_ID_HEADER } from "@/lib/audit/request-id";
import { clientIp, type Lockout } from "@/lib/auth/rate-limit";

/** Who an account is, as far as the log needs: from the database, never from the request. */
export interface Subject {
  id: string;
  role: string | null;
  /** username, else sign-in email: the same rule as every other record's actor label. */
  label: string | null;
  /** The restaurant they own, or work for. Null for platform accounts and for an account with none. */
  businessId: string | null;
}

/**
 * The first 8 hex characters of a KEYED hash (lib/audit/hash.ts) of what was typed (trimmed, lower-cased). People paste
 * passwords into the username box, so this must not be checkable against a wordlist: without the server's key it groups
 * repeats and says nothing else.
 */
export const identifierHash = (identifier: string): string => keyedHash("identifier", identifier.trim().toLowerCase()).slice(0, 8);

const ipOf = (h: Headers): string | null => {
  const ip = clientIp(h);
  return ip === "unknown" ? null : ip;
};

/** The context of one request: the actor (when known) and where it came from. */
export function securityContext(h: Headers, subject: Subject | null): AuditContext {
  return {
    actorId: subject?.id ?? null,
    actorRole: subject?.role ?? null,
    actorLabel: subject?.label ?? null,
    businessId: subject?.businessId ?? null,
    requestId: h.get(REQUEST_ID_HEADER),
    ip: ipOf(h),
    userAgent: h.get("user-agent"),
  };
}

/** The same, for code that has no `Request` (a server action, a guard): read from the request that is running, or empty outside one. */
export async function securityContextNow(subject: Subject | null): Promise<AuditContext> {
  try {
    return securityContext(await headers(), subject);
  } catch {
    return securityContext(new Headers(), subject);
  }
}

/** One account's subject, by id (one query). Null when there is no such account. */
export async function subjectOf(userId: string): Promise<Subject | null> {
  const rows = await query<{ role: string | null; label: string | null; business_id: string | null }>(
    `SELECT p.role, coalesce(p.username, u.email) AS label, coalesce(b.id, p.employer_business_id) AS business_id
       FROM public.users u
       LEFT JOIN public.user_profiles p ON p.id = u.id
       LEFT JOIN public.business_information b ON b.user_id = u.id
      WHERE u.id = $1`,
    [userId],
  );
  const row = rows[0];
  return row ? { id: userId, role: row.role, label: row.label, businessId: row.business_id } : null;
}

/** A sign-out. Best effort, like every observation: a failure to look the account up is logged by the recorder and ignored. */
export async function recordLogout(h: Headers, userId: string): Promise<void> {
  const subject = await subjectOf(userId).catch(() => null);
  if (!subject) return;
  recordAuditAfter(securityContext(h, subject), { action: "auth.logout", target: { type: "user", id: subject.id, label: subject.label } });
}

/** Confirming identity again before a sensitive change. `reason` is only for a failure. */
export async function recordReauth(h: Headers, userId: string, input: { method: SignInMethod; ok: boolean; reason?: string }): Promise<void> {
  const subject = await subjectOf(userId).catch(() => null);
  if (!subject) return;
  recordAuditAfter(securityContext(h, subject), {
    action: input.ok ? "auth.reauth.success" : "auth.reauth.failure",
    outcome: input.ok ? "success" : "failed",
    target: { type: "user", id: subject.id, label: subject.label },
    detail: input.ok ? { method: input.method } : { method: input.method, reason: input.reason ?? "wrong" },
  });
}

/** A request for a reset code. Names the account only when the address matches one; otherwise only the hash prefix, flagged unknown. */
export async function recordPasswordResetRequest(h: Headers, email: string): Promise<void> {
  const rows = await query<{ id: string }>(`SELECT id FROM public.users WHERE lower(email) = $1`, [email.trim().toLowerCase()]).catch(() => []);
  const subject = rows[0] ? await subjectOf(rows[0].id).catch(() => null) : null;
  const ctx = securityContext(h, subject);
  recordAuditAfter(ctx, {
    action: "auth.password.reset-request",
    // Anyone can ask for a code for any address: one row per address, name and minute, whether or not it is an account.
    eventId: derivedEventId("auth.password.reset-request", [ctx.ip ?? "", identifierHash(email), minuteBucket()]),
    target: subject ? { type: "user", id: subject.id, label: subject.label } : { type: "user", label: identifierHash(email) },
    detail: subject ? {} : { unknown: true },
  });
}

export type SignInMethod = "password" | "google";

export function recordLoginSuccess(h: Headers, subject: Subject, method: SignInMethod): void {
  recordAuditAfter(securityContext(h, subject), { action: "auth.login.success", target: { type: "user", id: subject.id, label: subject.label }, detail: { method } });
}

/**
 * A sign-in that did not happen. `subject` is the account the identifier matched, if any: then the row is the account's own
 * (its restaurant sees it, the identifier is its label). Without one the row has no restaurant, names nobody, and carries only
 * the hash prefix of what was typed.
 */
export function recordLoginFailure(
  h: Headers,
  input: { identifier: string; subject: Subject | null; reason: string; method: SignInMethod },
): void {
  const { subject } = input;
  const ctx = securityContext(h, subject);
  recordAuditAfter(ctx, {
    action: "auth.login.failure",
    outcome: "failed",
    // A name that matches no account costs nothing to invent, so it must not cost a row each time: one per address, name
    // and minute. (An account's own failures stay one row each: they are bounded by its lockout.)
    ...(subject ? {} : { eventId: derivedEventId("auth.login.failure", [ctx.ip ?? "", identifierHash(input.identifier), minuteBucket()]) }),
    target: subject ? { type: "user", id: subject.id, label: subject.label } : { type: "user", label: identifierHash(input.identifier) },
    detail: { method: input.method, reason: input.reason, ...(subject ? {} : { unknown: true }) },
  });
}

/**
 * A request refused because a limit is holding. One event per observed lockout end (plan section 7): the id comes from the
 * throttle's kind, key and lift time, so the same lockout seen by many requests is one row. Platform-only: no account is
 * looked up, so there is no restaurant to show it to, and the key is shown only as a hash prefix.
 */
export function recordLoginBlocked(h: Headers, lockout: Lockout): void {
  recordAuditAfter(securityContext(h, null), {
    action: "auth.login.blocked",
    outcome: "denied",
    eventId: derivedEventId("auth.login.blocked", [lockout.kind, lockout.key, lockout.liftsAt]),
    target: { type: "throttle", label: identifierHash(lockout.key) },
    detail: { throttle: lockout.kind, until: new Date(lockout.liftsAt).toISOString() },
  });
}

/** A signed-in person was refused something. At most one row per person and permission per fixed minute. */
export function recordAccessDenied(ctx: AuditContext, permission: string): void {
  if (!ctx.actorId) return;
  recordAuditAfter(ctx, {
    action: "access.denied",
    outcome: "denied",
    eventId: derivedEventId("access.denied", [ctx.actorId, permission, minuteBucket()]),
    detail: { permission },
  });
}

/**
 * A refusal at the permission guard, for a signed-in person. Off unless AUDIT_DENIED_ENABLED, and never able to change the
 * answer: any failure here is swallowed. The row is the person's own (their restaurant sees it), one per permission per minute.
 */
export async function noteAccessDenied(userId: string, permission: string): Promise<void> {
  if (!isDeniedLoggingEnabled()) return;
  try {
    const subject = await subjectOf(userId);
    if (subject) recordAccessDenied(await securityContextNow(subject), permission);
  } catch (error) {
    console.error("[audit] could not note a refusal:", (error as Error).message);
  }
}

/** Whether refusals are logged at all: off until a release has run cleanly, because an old page can call a guarded action on load. */
export const isDeniedLoggingEnabled = (): boolean => process.env.AUDIT_DENIED_ENABLED === "true";
