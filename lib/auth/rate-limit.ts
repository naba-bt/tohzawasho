// lib/auth/rate-limit.ts
// Database-backed attempt limits for sign-in and password reset, per client IP and per account.
// Stored in auth_attempts (db/local/010_auth_attempts.sql) so the limits survive restarts and
// apply across server processes.
import { query, queryOne } from "@/lib/db";

export type AttemptKind =
  | "login_ip"
  | "login_account"
  | "reset_account"
  | "google_start_ip"
  | "google_callback_ip"
  | "invite_actor"
  | "invite_address";

const LIMITS: Record<AttemptKind, { max: number; windowMinutes: number }> = {
  login_ip: { max: 20, windowMinutes: 15 },
  login_account: { max: 5, windowMinutes: 15 },
  reset_account: { max: 3, windowMinutes: 60 },
  // Every request to the two Google routes counts, not only failures: they cost a database row each.
  google_start_ip: { max: 30, windowMinutes: 15 },
  google_callback_ip: { max: 30, windowMinutes: 15 },
  // Sending an invitation mails a stranger: bounded per person who sends and per address that receives, whatever the outcome.
  invite_actor: { max: 60, windowMinutes: 60 },
  invite_address: { max: 3, windowMinutes: 60 },
};

export function clientIp(headers: Headers): string {
  return (
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    headers.get("x-real-ip") ||
    "unknown"
  );
}

/** A limit that is holding: which one, for what, and the moment it lifts. */
export interface Lockout {
  kind: AttemptKind;
  key: string;
  /** When the oldest of the last `max` attempts leaves the window, in epoch milliseconds. */
  liftsAt: number;
  /** Seconds from now until then (at least 1). */
  seconds: number;
}

/**
 * The lockout on this kind and key, or null when under the limit. The throttle is a rolling window: it locks when the last
 * `max` attempts are all inside it, and lifts when the oldest of them leaves. `liftsAt` is that moment, which stays the same for
 * as long as no further attempt is recorded; the audit log keys its "blocked" event on it (plan section 7).
 */
export async function lockoutOf(kind: AttemptKind, key: string): Promise<Lockout | null> {
  const { max, windowMinutes } = LIMITS[kind];
  const rows = await query<{ created_at: string }>(
    `SELECT created_at FROM auth_attempts
      WHERE kind = $1 AND key = $2 AND created_at > now() - make_interval(mins => $3)
      ORDER BY created_at DESC
      LIMIT $4`,
    [kind, key, windowMinutes, max],
  );
  if (rows.length < max) return null;

  // The limit lifts when the oldest of the last `max` attempts leaves the window.
  const oldest = new Date(rows[rows.length - 1].created_at).getTime();
  const liftsAt = oldest + windowMinutes * 60 * 1000;
  return { kind, key, liftsAt, seconds: Math.max(1, Math.ceil((liftsAt - Date.now()) / 1000)) };
}

/** Seconds until another attempt is allowed, or 0 when under the limit. */
export async function retryAfterSeconds(
  kind: AttemptKind,
  key: string,
): Promise<number> {
  return (await lockoutOf(kind, key))?.seconds ?? 0;
}

export async function recordAttempt(
  kind: AttemptKind,
  key: string,
): Promise<void> {
  await query("INSERT INTO auth_attempts (kind, key) VALUES ($1, $2)", [
    kind,
    key,
  ]);
  // Keep the table small: drop anything older than a day.
  await queryOne("DELETE FROM auth_attempts WHERE created_at < now() - interval '1 day'");
}

export async function clearAttempts(
  kind: AttemptKind,
  key: string,
): Promise<void> {
  await query("DELETE FROM auth_attempts WHERE kind = $1 AND key = $2", [
    kind,
    key,
  ]);
}
