// lib/auth/own-password.ts
// A signed-in person changing their OWN password (docs/plans/audit-logging.md, 5.2). The new password and the record of the change
// are ONE transaction, so there is never a changed password with no record; the record names the person and when, never the
// password. Verifying the CURRENT password stays with the caller (it signs in with it first, as before).
import { withTransaction } from "@/lib/db";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordAudit } from "@/lib/audit/record";
import { mayUsePassword, PASSWORD_OFF_MESSAGE } from "@/lib/auth/password-policy";
import { destroyOtherSessions, hashPassword } from "@/lib/auth/session";

export type OwnPasswordResult = { ok: true } | { ok: false; error: string };

export async function changeOwnPassword(input: { userId: string; newPassword: string; audit: AuditContext }): Promise<OwnPasswordResult> {
  // Hashing is slow; do it before the transaction opens so no lock is held while it runs.
  const hash = await hashPassword(input.newPassword);
  const result = await withTransaction(async (client): Promise<OwnPasswordResult> => {
    const { rows } = await client.query<{ role: string | null }>(`SELECT role FROM public.user_profiles WHERE id = $1 FOR UPDATE`, [input.userId]);
    // No path sets a password for a role whose password sign-in is switched off (the same rule as every other path).
    if (!rows[0] || !mayUsePassword(rows[0].role)) return { ok: false, error: PASSWORD_OFF_MESSAGE };
    await client.query(`UPDATE public.users SET password_hash = $2, updated_at = now() WHERE id = $1`, [input.userId, hash]);
    await recordAudit(client, input.audit, { action: "account.password.change", target: { type: "user", id: input.userId, label: input.audit.actorLabel } });
    return { ok: true };
  });
  // After the commit, as the shim did: a changed password signs out every other device; this one stays signed in.
  if (result.ok) await destroyOtherSessions(input.userId);
  return result;
}
