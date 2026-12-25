// lib/auth/session.ts
// Custom session auth on plain Postgres (replaces Supabase Auth).
import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "crypto";
import { cookies } from "next/headers";
import { query, queryOne } from "@/lib/db";
import type { Role } from "@/lib/auth/permissions";
import { mayUsePassword } from "@/lib/auth/password-policy";
import type { Subject } from "@/lib/audit/security";
import { staffRefusal } from "@/lib/plans/subscription";

export const SESSION_COOKIE = "tzs_session";
const SESSION_DAYS = 7;

export interface SessionUser {
  id: string;
  email: string;
}

const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

// A valid bcrypt hash (cost 10, 60 chars). A malformed one makes bcrypt return at once, which
// lets callers tell unknown from known accounts by response time.
export const DUMMY_PASSWORD_HASH = bcrypt.hashSync("not-a-real-password", 10);

export const hashPassword = (password: string) => bcrypt.hash(password, 10);
export const verifyPassword = (password: string, hash: string) =>
  bcrypt.compare(password, hash);

/**
 * `subject` is the account the email matched, for the audit log only (plan 5.3): who it is, its role and its restaurant, read in
 * the SAME query that checks the password, so a known account costs no extra lookup and an unknown one skips none. It is
 * null when no account matched. It carries no hash and never leaves the server: callers pass it to the audit helpers and
 * keep the HTTP answer exactly as it was.
 */
export type PasswordResult =
  | { ok: true; user: SessionUser; subject: Subject }
  | { ok: false; reason: "invalid" | "password_off"; subject: Subject | null };

/**
 * Check email + password, and say why when it fails. Every password check in the app ends here (the login route,
 * "type your password again", the compatibility sign-in), so the rules below hold for all of them:
 *   - an account with no password (Google only: password_hash is NULL) never passes, not even with the dummy hash's own
 *     password. The comparison for it still runs against a throwaway hash, so it costs what any failure costs;
 *   - a role that PASSWORD_LOGIN_ROLES has switched off never passes, even with the right password. the reason
 *     is "password_off" for the caller's own records, but the login route must answer it like any wrong password: only
 *     someone who knew the password could see a different answer, which is exactly what a credential-stuffing list wants.
 */
export async function checkPassword(email: string, password: string): Promise<PasswordResult> {
  const row = await queryOne<{ id: string; email: string; password_hash: string | null; role: string | null; username: string | null; business_id: string | null }>(
    `SELECT u.id, u.email, u.password_hash, p.role, p.username, coalesce(b.id, p.employer_business_id) AS business_id
       FROM users u
       LEFT JOIN user_profiles p ON p.id = u.id
       LEFT JOIN business_information b ON b.user_id = u.id
      WHERE u.email = $1`,
    [email.toLowerCase().trim()],
  );
  const hash = row?.password_hash ?? DUMMY_PASSWORD_HASH;
  const matches = await verifyPassword(password, hash);
  const subject: Subject | null = row ? { id: row.id, role: row.role, label: row.username ?? row.email, businessId: row.business_id } : null;
  if (!row || row.password_hash === null || !matches) return { ok: false, reason: "invalid", subject };
  if (!mayUsePassword(row.role)) return { ok: false, reason: "password_off", subject };
  return { ok: true, user: { id: row.id, email: row.email }, subject: subject! };
}

/** Check email + password. Returns the user, or null for any failure. */
export async function authenticate(email: string, password: string): Promise<SessionUser | null> {
  const result = await checkPassword(email, password);
  return result.ok ? result.user : null;
}

/** True when the account has a password (false: it signs in with Google only, or the account does not exist). */
export async function hasPassword(userId: string): Promise<boolean> {
  const row = await queryOne<{ has: boolean }>("SELECT password_hash IS NOT NULL AS has FROM users WHERE id = $1", [userId]);
  return row?.has === true;
}

/** The stored hash of the session cookie this request carries, or null. */
export async function currentSessionHash(): Promise<string | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? hashToken(token) : null;
}

/** How long a "confirm with Google" counts for a sensitive action. */
export const REAUTH_MINUTES = 10;

/** Records that the person just confirmed with Google in THIS session (and only for this user). */
export async function markSessionConfirmed(userId: string): Promise<boolean> {
  const hash = await currentSessionHash();
  if (!hash) return false;
  const rows = await query<{ id: string }>(
    "UPDATE sessions SET reauthed_at = now() WHERE token_hash = $1 AND user_id = $2 AND expires_at > now() RETURNING id",
    [hash, userId],
  );
  return rows.length === 1;
}

/** Did this session confirm with Google in the last few minutes? */
export async function sessionRecentlyConfirmed(userId: string): Promise<boolean> {
  const hash = await currentSessionHash();
  if (!hash) return false;
  const row = await queryOne<{ ok: boolean }>(
    `SELECT (reauthed_at > now() - make_interval(mins => $3)) AS ok FROM sessions WHERE token_hash = $1 AND user_id = $2 AND expires_at > now()`,
    [hash, userId, REAUTH_MINUTES],
  );
  return row?.ok === true;
}

/** Create a session row and set the cookie. Call from a route handler or server action. */
export async function createSession(userId: string): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);

  await query(
    "INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)",
    [userId, hashToken(token), expiresAt],
  );

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    // COOKIE_SECURE=false lets a test server without HTTPS log in; leave it unset in production.
    secure: process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false",
    path: "/",
    expires: expiresAt,
  });
}

/** Current user from the session cookie, or null. Safe to call from Server Components. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return getUserByToken(token);
}

/**
 * Same lookup for callers that already have the raw token (e.g. middleware-style code).
 *
 * A staff account's session also stops counting while the restaurant's plan does not include staff accounts
 * (docs/plans/subscription-plans.md, 9.4). Checked here, where every page, action, route and open stream asks who is signed
 * in, so none of them can forget it. The session row stays, and counts again if the plan does.
 */
export async function getUserByToken(token: string): Promise<SessionUser | null> {
  // Only approved accounts have a live session: rejecting or suspending an account cuts it off
  // at once, without waiting for its cookie to expire.
  const row = await queryOne<SessionUser & { role: string; employer_business_id: string | null }>(
    `SELECT u.id, u.email, p.role, p.employer_business_id
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN user_profiles p ON p.id = u.id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND p.status = 'approved'`,
    [hashToken(token)],
  );
  if (!row || (await staffRefusal(row.role, row.employer_business_id))) return null;
  return { id: row.id, email: row.email };
}

export interface SessionContext extends SessionUser {
  role: Role;
  status: "pending" | "approved" | "rejected";
  first_login: boolean;
  business_name: string;
  phone_number: string | null;
  employer_business_id: string | null;
}

/** Session user plus profile, for role checks (middleware, route guards). The same sessions count as in getUserByToken. */
export async function getContextByToken(token: string): Promise<SessionContext | null> {
  const session = await queryOne<SessionContext>(
    `SELECT u.id, u.email, p.role, p.status, p.first_login, p.business_name,
            p.phone_number, p.employer_business_id
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN user_profiles p ON p.id = u.id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND p.status = 'approved'`,
    [hashToken(token)],
  );
  return session && (await staffRefusal(session.role, session.employer_business_id)) ? null : session;
}

export async function getSessionContext(): Promise<SessionContext | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? getContextByToken(token) : null;
}

/** Delete the current session and clear the cookie. */
export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (token) {
    await query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
  }
  cookieStore.delete(SESSION_COOKIE);
}

/** Remove every session for a user (password change, account deletion). */
export async function destroyAllSessions(userId: string): Promise<void> {
  await query("DELETE FROM sessions WHERE user_id = $1", [userId]);
}

/**
 * End the user's other sessions but keep the one making this request, so a password change
 * signs out every other device without logging the person out of the one they are using.
 */
export async function destroyOtherSessions(userId: string): Promise<void> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) {
    await destroyAllSessions(userId);
    return;
  }
  await query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [
    userId,
    hashToken(token),
  ]);
}

// Longest rate-limit window in lib/auth/rate-limit.ts is 60 minutes; a day keeps a wide margin.
const AUTH_ATTEMPT_RETENTION = "1 day";

/** Delete expired sessions and old throttling rows. Called by the cleanup endpoint. */
export async function pruneStaleAuthData(): Promise<{
  sessions: number;
  attempts: number;
}> {
  const sessions = await query(
    "DELETE FROM sessions WHERE expires_at <= now() RETURNING 1",
  );
  const attempts = await query(
    "DELETE FROM auth_attempts WHERE created_at < now() - $1::interval RETURNING 1",
    [AUTH_ATTEMPT_RETENTION],
  );
  return { sessions: sessions.length, attempts: attempts.length };
}
