// lib/auth/invite-delivery.ts
// Sends the invitation e-mails queued in invite_deliveries (written in the same transaction as the invite, so an
// invite never exists without a mail waiting for it, and a failed send is simply tried again). The once-a-minute
// tick (lib/jobs/tick.ts) calls this, and so does the route that created the invite, so the mail normally goes at once.
//
// A row is CLAIMED with a lease before it is sent (like the notification outbox): two overlapping runs never send
// the same mail. A row for an invite that is no longer open (revoked, accepted, replaced, expired) is dropped without
// sending. A mail that keeps failing is tried 8 times with a growing wait, then left for the clean-up.
import { query } from "@/lib/db";
import { decryptSecret } from "@/lib/auth/google/crypto";
import { sendInviteEmail } from "@/lib/email/service";
import { INVITE_DAYS } from "@/lib/auth/invites";

const MAX_ATTEMPTS = 8;
const LEASE_SECONDS = 120;
const ROLE_LABEL: Record<string, string> = { "restaurant-admin": "a restaurant admin", "platform-admin": "a platform admin" };

export interface InviteDeliveryResult {
  sent: number;
  failed: number;
  dropped: number;
  pruned: number;
}

/** The link in the mail. Built from the public address, never from a request. */
export const inviteLink = (token: string): string => `${(process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "")}/invite?token=${encodeURIComponent(token)}`;

export async function deliverInvites(limit = 10): Promise<InviteDeliveryResult> {
  const result: InviteDeliveryResult = { sent: 0, failed: 0, dropped: 0, pruned: 0 };
  const secret = process.env.OAUTH_FLOW_SECRET;
  if (!secret) return result;

  const claimed = await query<{ id: string; invite_id: string; token_enc: string; attempts: number }>(
    `UPDATE invite_deliveries
        SET attempts = attempts + 1, lease_until = now() + make_interval(secs => $2)
      WHERE id IN (SELECT id FROM invite_deliveries
                    WHERE sent_at IS NULL AND attempts < $3 AND next_attempt_at <= now() AND (lease_until IS NULL OR lease_until < now())
                    ORDER BY next_attempt_at
                    LIMIT $1
                      FOR UPDATE SKIP LOCKED)
      RETURNING id, invite_id, token_enc, attempts`,
    [limit, LEASE_SECONDS, MAX_ATTEMPTS],
  );

  for (const job of claimed) {
    const invite = await query<{ email: string; role: string; live: boolean; place: string | null; inviter: string | null }>(
      `SELECT i.email, i.role, (i.status = 'open' AND i.expires_at > now()) AS live,
              (SELECT p.business_name FROM business_information b JOIN user_profiles p ON p.id = b.user_id WHERE b.id = i.business_id) AS place,
              (SELECT p.business_name FROM user_profiles p WHERE p.id = i.invited_by) AS inviter
         FROM user_invites i WHERE i.id = $1`,
      [job.invite_id],
    );
    const row = invite[0];
    if (!row || !row.live) {
      await query("DELETE FROM invite_deliveries WHERE id = $1", [job.id]);
      result.dropped++;
      continue;
    }
    let outcome: { success: boolean; error?: string };
    try {
      outcome = await sendInviteEmail({
        to: row.email,
        link: inviteLink(decryptSecret(job.token_enc, secret)),
        roleLabel: ROLE_LABEL[row.role] ?? "an admin",
        place: row.place,
        inviter: row.inviter,
        expiresInDays: INVITE_DAYS,
      });
    } catch (error) {
      outcome = { success: false, error: (error as Error).message };
    }
    if (outcome.success) {
      // Sent: the encrypted token is not needed any more, so the row goes.
      await query("DELETE FROM invite_deliveries WHERE id = $1", [job.id]);
      result.sent++;
    } else {
      const wait = Math.min(60 * 2 ** (job.attempts - 1), 3600); // 1, 2, 4 ... minutes, at most an hour
      await query(
        `UPDATE invite_deliveries SET lease_until = NULL, next_attempt_at = now() + make_interval(secs => $2), last_error = $3 WHERE id = $1`,
        [job.id, wait, (outcome.error ?? "send failed").slice(0, 200)],
      );
      result.failed++;
    }
  }

  // Housekeeping: a mail that gave up, or one for an invite that is closed, holds an encrypted token for nothing.
  const pruned = await query<{ id: string }>(
    `DELETE FROM invite_deliveries d
      WHERE d.created_at < now() - interval '8 days'
         OR NOT EXISTS (SELECT 1 FROM user_invites i WHERE i.id = d.invite_id AND i.status = 'open' AND i.expires_at > now())
      RETURNING d.id`,
  );
  result.pruned = pruned.length;
  return result;
}
