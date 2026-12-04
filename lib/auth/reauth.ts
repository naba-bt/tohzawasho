// lib/auth/reauth.ts
// "Type your password again" for sensitive changes (linking Google, resetting a staff password). Being signed in
// is not enough for these: a left-open laptop or a stolen cookie must not be able to attach a login method or
// take over another account. The check shares the sign-in throttle, so it cannot be used to guess the password.
import { authenticate } from "@/lib/auth/session";
import { clearAttempts, clientIp, recordAttempt, retryAfterSeconds } from "@/lib/auth/rate-limit";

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
    return { ok: false, reason: "wrong", error: "Incorrect password" };
  }
  await clearAttempts("login_account", accountKey);
  return { ok: true };
}
