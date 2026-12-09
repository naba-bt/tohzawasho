// lib/auth/reauth.ts
// "Type your password again" for sensitive changes (linking Google, resetting a staff password). Being signed in
// is not enough for these: a left-open laptop or a stolen cookie must not be able to attach a login method or
// take over another account. The check shares the sign-in throttle, so it cannot be used to guess the password.
import { authenticate, sessionRecentlyConfirmed } from "@/lib/auth/session";
import { mayUsePassword } from "@/lib/auth/password-policy";
import { mayUseGoogle } from "@/lib/auth/google/config";
import { findIdentityForUser } from "@/lib/auth/google/flows";
import { queryOne } from "@/lib/db";
import { clearAttempts, clientIp, recordAttempt, retryAfterSeconds } from "@/lib/auth/rate-limit";
import { recordReauth } from "@/lib/audit/security";

export type PasswordCheck =
  | { ok: true }
  | { ok: false; reason: "missing" | "wrong" | "throttled"; error: string; retryAfter?: number };

export async function confirmPassword(
  user: { id: string; email: string },
  password: string,
  headers: Headers,
): Promise<PasswordCheck> {
  if (!password) return { ok: false, reason: "missing", error: "Enter your password to continue" };

  const ip = clientIp(headers);
  const accountKey = user.email.toLowerCase();
  const wait = Math.max(await retryAfterSeconds("login_ip", ip), await retryAfterSeconds("login_account", accountKey));
  if (wait > 0) return { ok: false, reason: "throttled", error: "Too many failed attempts. Please try again later.", retryAfter: wait };

  const confirmed = await authenticate(user.email, password);
  if (!confirmed || confirmed.id !== user.id) {
    await recordAttempt("login_ip", ip);
    await recordAttempt("login_account", accountKey);
    await recordReauth(headers, user.id, { method: "password", ok: false, reason: "wrong" });
    return { ok: false, reason: "wrong", error: "Incorrect password" };
  }
  await clearAttempts("login_account", accountKey);
  await recordReauth(headers, user.id, { method: "password", ok: true });
  return { ok: true };
}

export type SensitiveCheck = { ok: true } | { ok: false; error: string; needsGoogle?: boolean };

/**
 * The check before a sensitive change (resetting a staff password, renaming a staff login). Either way of proving it is
 * the account holder is accepted:
 *   - they confirmed with Google in this session in the last few minutes (anyone who has linked Google can do this), or
 *   - they type their password, if their role still has one.
 * A role whose password is switched off, or an account that has no password (an invited admin, a Google sign-up), and who
 * has not just confirmed with Google, is told to confirm with Google: asking for a password they do not have only ever says
 * "incorrect".
 */
export async function confirmSensitive(
  user: { id: string; email: string },
  password: string,
  headers: Headers,
): Promise<SensitiveCheck> {
  if (await sessionRecentlyConfirmed(user.id)) return { ok: true };
  // Wherever Google is on for the person's role, Google is the only way to prove it: a password, even a correct one, does not stand in.
  if ((await confirmsWithGoogle(user.id)) || !(await takesPassword(user.id))) return { ok: false, needsGoogle: true, error: "Confirm with Google to continue" };
  const check = await confirmPassword(user, password, headers);
  return check.ok ? { ok: true } : { ok: false, error: check.error };
}

/**
 * What the staff-credential screens need to ask: "confirm with Google" (and whether that was just done, and whether the account has
 * linked Google yet), or, only where Google is off for the person's role, a password.
 */
export async function confirmationState(userId: string): Promise<{ mode: "password" | "google"; confirmed: boolean; linked: boolean }> {
  const google = (await confirmsWithGoogle(userId)) || !(await takesPassword(userId));
  return { mode: google ? "google" : "password", confirmed: await sessionRecentlyConfirmed(userId), linked: (await findIdentityForUser(userId)) !== null };
}

/** Google is on for this person's role (switched on, and the role is in GOOGLE_LOGIN_ROLES). */
async function confirmsWithGoogle(userId: string): Promise<boolean> {
  const row = await queryOne<{ role: string }>("SELECT role FROM user_profiles WHERE id = $1", [userId]);
  return !!row && mayUseGoogle(row.role);
}

/** Can this person prove themselves with a password: their role allows one AND the account has one. */
async function takesPassword(userId: string): Promise<boolean> {
  const row = await queryOne<{ role: string; has_password: boolean }>(
    "SELECT p.role, (u.password_hash IS NOT NULL) AS has_password FROM user_profiles p JOIN users u ON u.id = p.id WHERE p.id = $1",
    [userId],
  );
  return !!row && row.has_password && mayUsePassword(row.role);
}
