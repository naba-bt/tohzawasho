// lib/auth/google/flows.ts
// The database side of Google sign-in: one row per attempt in flight (oauth_flows) and one row per linked
// Google account (user_identities). See db/local/047_google_identities.sql.
//
// A flow is bound to the browser that started it: the `state` in the URL is only half of it, and the other half
// is a random value held in an httpOnly cookie (hashed here). A callback that has the state but not the cookie
// does not consume the flow. A flow is consumed by one atomic UPDATE, so a replayed callback, or two callbacks
// racing, get nothing the second time.
import { query, queryOne, withTransaction } from "@/lib/db";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordAudit } from "@/lib/audit/record";
import { decryptSecret, encryptSecret, randomToken, sha256Hex } from "@/lib/auth/google/crypto";

export const FLOW_MINUTES = 10;
export type FlowPurpose = "sign-in" | "link" | "invite" | "signup" | "reauth" | "recover";

/** Each flow has its own cookie, so two tabs started together never overwrite each other. */
export const flowCookieName = (state: string): string => `tzs_oauth_${sha256Hex(state).slice(0, 16)}`;
export const FLOW_COOKIE_PATH = "/api/auth/google";
export const FLOW_COOKIE_SECONDS = FLOW_MINUTES * 60;

export interface StartedFlow {
  state: string;
  nonce: string;
  verifier: string;
  /** Goes in the browser-binding cookie named flowCookieName(state). */
  browserToken: string;
}

export async function createFlow(input: {
  purpose: FlowPurpose;
  userId?: string;
  /** The invitation this flow is for (an invite flow). */
  inviteId?: string;
  /** The pending signup request this flow is for (a signup flow). */
  signupId?: string;
  /** The recovery link this flow is for (a recover flow). */
  recoveryId?: string;
  secret: string;
}): Promise<StartedFlow> {
  if ((input.purpose === "link" || input.purpose === "reauth") && !input.userId) throw new Error(`a ${input.purpose} flow needs the local user`);
  if (input.purpose === "invite" && !input.inviteId) throw new Error("an invite flow needs the invitation");
  if (input.purpose === "recover" && !input.recoveryId) throw new Error("a recover flow needs the recovery link");
  if (input.purpose === "signup" && !input.signupId) throw new Error("a signup flow needs the signup request");
  const flow: StartedFlow = {
    state: randomToken(),
    nonce: randomToken(),
    verifier: randomToken(48), // 64 characters: inside the 43 to 128 that PKCE allows
    browserToken: randomToken(),
  };
  await query(
    `INSERT INTO oauth_flows (state_hash, browser_hash, purpose, user_id, nonce, code_verifier_enc, expires_at, invite_id, signup_id, recovery_id)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7), $8, $9, $10)`,
    [
      sha256Hex(flow.state),
      sha256Hex(flow.browserToken),
      input.purpose,
      input.userId ?? null,
      flow.nonce,
      encryptSecret(flow.verifier, input.secret),
      FLOW_MINUTES,
      input.inviteId ?? null,
      input.signupId ?? null,
      input.recoveryId ?? null,
    ],
  );
  // Keep the table small: nothing older than a day is ever read.
  await query("DELETE FROM oauth_flows WHERE expires_at < now() - interval '1 day'");
  return flow;
}

export interface ConsumedFlow {
  purpose: string;
  userId: string | null;
  inviteId: string | null;
  signupId: string | null;
  recoveryId: string | null;
  nonce: string;
  verifier: string;
}

/**
 * Uses the flow up, once. Needs the right state AND the browser's own token, a flow that has not expired and one
 * that has not been used. Anything else returns null and consumes nothing.
 */
export async function consumeFlow(state: string, browserToken: string, secret: string): Promise<ConsumedFlow | null> {
  const row = await queryOne<{
    purpose: string;
    user_id: string | null;
    invite_id: string | null;
    signup_id: string | null;
    recovery_id: string | null;
    nonce: string;
    code_verifier_enc: string;
  }>(
    `UPDATE oauth_flows
        SET consumed_at = now()
      WHERE state_hash = $1 AND browser_hash = $2 AND consumed_at IS NULL AND expires_at > now()
      RETURNING purpose, user_id, invite_id, signup_id, recovery_id, nonce, code_verifier_enc`,
    [sha256Hex(state), sha256Hex(browserToken)],
  );
  if (!row) return null;
  try {
    return { purpose: row.purpose, userId: row.user_id, inviteId: row.invite_id, signupId: row.signup_id, recoveryId: row.recovery_id, nonce: row.nonce, verifier: decryptSecret(row.code_verifier_enc, secret) };
  } catch {
    return null; // the secret changed or the row was altered: the flow is spent either way
  }
}

// --- identities ------------------------------------------------------------------------------------------

export interface GoogleIdentity {
  id: string;
  userId: string;
  subject: string;
  email: string;
}

const identityOf = (row: { id: string; user_id: string; provider_subject: string; email_at_link: string } | null): GoogleIdentity | null =>
  row ? { id: row.id, userId: row.user_id, subject: row.provider_subject, email: row.email_at_link } : null;

export async function findIdentityBySubject(subject: string): Promise<GoogleIdentity | null> {
  return identityOf(
    await queryOne(
      "SELECT id, user_id, provider_subject, email_at_link FROM user_identities WHERE provider = 'google' AND provider_subject = $1",
      [subject],
    ),
  );
}

export async function findIdentityForUser(userId: string): Promise<GoogleIdentity | null> {
  return identityOf(
    await queryOne(
      "SELECT id, user_id, provider_subject, email_at_link FROM user_identities WHERE provider = 'google' AND user_id = $1",
      [userId],
    ),
  );
}

export type LinkResult = "linked" | "subject_in_use" | "user_already_linked";

/**
 * Attaches a Google account to a local account. A Google account that belongs to another local account is never
 * moved (no matter what its e-mail says), and an account keeps the one Google identity it first linked.
 */
export async function linkIdentity(input: { userId: string; subject: string; email: string; audit: AuditContext }): Promise<LinkResult> {
  // The link and its security event commit together: a Google login method is never attached without a record of it.
  const inserted = await withTransaction(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO user_identities (user_id, provider, provider_subject, email_at_link)
       VALUES ($1, 'google', $2, $3)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [input.userId, input.subject, input.email],
    );
    if (!rows[0]) return null;
    await recordAudit(client, input.audit, { action: "auth.google.link", target: { type: "user", id: input.userId, label: input.audit.actorLabel ?? null } });
    return rows[0];
  });
  if (inserted) return "linked";
  const owner = await findIdentityBySubject(input.subject);
  if (owner) return owner.userId === input.userId ? "linked" : "subject_in_use";
  return "user_already_linked";
}

export async function recordGoogleSignIn(identityId: string): Promise<void> {
  await query("UPDATE user_identities SET last_sign_in_at = now() WHERE id = $1", [identityId]);
}
