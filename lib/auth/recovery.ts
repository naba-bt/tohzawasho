// lib/auth/recovery.ts
// The person's side of account recovery (db/local/052_account_recovery.sql; the operator's side is
// scripts/operator-recover.mjs). The link is a bearer secret: whoever opens it and signs in with a Google account gets
// that account, so the operator hands it only to a person they have verified, and it works once, for one hour.
//
// Accepting, in ONE transaction: the link is still unused, unwithdrawn and live; the account is still approved and still
// of a role that signs in with Google; that Google account does not belong to some other account here; then the account's
// Google identity is REPLACED by this one, its sessions end, and the audit row is written. The Google e-mail is not
// compared with anything: the person's identity was checked by the operator, not by an address.
import { query, withTransaction } from "@/lib/db";
import { mayUseGoogle, platformDomainAllows } from "@/lib/auth/google/config";
import { sha256Hex } from "@/lib/auth/google/crypto";
import { ROLLOUT_ROLES } from "@/lib/auth/google/rollout";

export interface RecoveryPreview {
  id: string;
  email: string;
  role: string;
}

/** An open, live recovery link for this token, or null. */
export async function findOpenRecovery(token: string): Promise<RecoveryPreview | null> {
  if (!token || token.length > 200) return null;
  const rows = await query<{ id: string; email: string; role: string }>(
    `SELECT r.id, u.email, p.role
       FROM account_recoveries r JOIN users u ON u.id = r.user_id JOIN user_profiles p ON p.id = r.user_id
      WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.revoked_at IS NULL AND r.expires_at > now() AND p.status = 'approved'`,
    [sha256Hex(token)],
  );
  return rows[0] ?? null;
}

export type RecoveryFailure = "recover_invalid" | "recover_unavailable" | "recover_google_in_use";
export type RecoveryResult = { ok: true; userId: string; role: string; firstLogin: boolean } | { ok: false; code: RecoveryFailure };

class Refused extends Error {
  constructor(readonly code: RecoveryFailure) {
    super(code);
  }
}
const deny = (code: RecoveryFailure): never => {
  throw new Refused(code);
};

export async function completeRecovery(input: { recoveryId: string; subject: string; email: string; hostedDomain?: string }): Promise<RecoveryResult> {
  try {
    return await withTransaction(async (client): Promise<RecoveryResult> => {
      const { rows } = await client.query<{ id: string; user_id: string; reason: string; verified_by: string; used_at: string | null; revoked_at: string | null; live: boolean }>(
        `SELECT id, user_id, reason, verified_by, used_at, revoked_at, (expires_at > now()) AS live FROM account_recoveries WHERE id = $1 FOR UPDATE`,
        [input.recoveryId],
      );
      const recovery = rows[0];
      if (!recovery || recovery.used_at || recovery.revoked_at || !recovery.live) return deny("recover_invalid");

      const account = await client.query<{ role: string; status: string; first_login: boolean }>(
        `SELECT role, status, first_login FROM user_profiles WHERE id = $1 FOR UPDATE`,
        [recovery.user_id],
      );
      const profile = account.rows[0];
      if (!profile || profile.status !== "approved" || !(ROLLOUT_ROLES as readonly string[]).includes(profile.role)) return deny("recover_unavailable");
      if (!mayUseGoogle(profile.role) || !platformDomainAllows(profile.role, input.hostedDomain)) return deny("recover_unavailable");

      const owner = await client.query<{ user_id: string }>(`SELECT user_id FROM user_identities WHERE provider = 'google' AND provider_subject = $1`, [input.subject]);
      if (owner.rows[0] && owner.rows[0].user_id !== recovery.user_id) return deny("recover_google_in_use");

      await client.query(`DELETE FROM user_identities WHERE user_id = $1 AND provider = 'google'`, [recovery.user_id]);
      await client.query(`INSERT INTO user_identities (user_id, provider, provider_subject, email_at_link, last_sign_in_at) VALUES ($1, 'google', $2, $3, now())`, [
        recovery.user_id,
        input.subject,
        input.email,
      ]);
      await client.query(`UPDATE account_recoveries SET used_at = now() WHERE id = $1`, [recovery.id]);
      await client.query(`DELETE FROM sessions WHERE user_id = $1`, [recovery.user_id]);
      await client.query(
        `INSERT INTO account_audit_log (actor_id, actor_role, action, target_id, target_label, to_role, detail)
         VALUES (NULL, 'operator', 'recovery', $1, $2, $3, $4)`,
        [recovery.user_id, input.email, profile.role, JSON.stringify({ stage: "completed", recovery: recovery.id, reason: recovery.reason, verified_by: recovery.verified_by })],
      );
      return { ok: true, userId: recovery.user_id, role: profile.role, firstLogin: profile.first_login };
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, code: error.code };
    const e = error as { code?: string; constraint?: string };
    if (e.code === "23505") return { ok: false, code: "recover_google_in_use" };
    console.error("[recovery] failed:", (error as Error).message);
    return { ok: false, code: "recover_unavailable" };
  }
}
