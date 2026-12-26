// lib/auth/invites.ts
// Inviting a restaurant admin (the owner does it) or a platform admin (the super admin does it) to sign in with
// Google. docs/plans/rbac-google-oauth-and-roles.md, phase 3. Tables: db/local/052_user_invites.sql.
//
// The rules, in one place:
//   - the invite is for ONE e-mail, normalised; only a Google account whose VERIFIED e-mail is exactly that one
//     can accept it. The token in the link proves nothing by itself: a leaked link is useless to anyone else;
//   - only a HASH of the token is stored. The raw token waits, encrypted, in invite_deliveries until the mail is sent;
//   - at most one OPEN invite per e-mail (a unique index). An invite that has run out of time is marked 'expired'
//     in the same transaction that issues its replacement;
//   - an invite never turns an existing account into something else: an e-mail that already has an account cannot
//     be invited, and accepting re-checks that, so a new account is the only thing acceptance can create;
//   - the restaurant comes from the inviter, never from the request. Acceptance re-checks the inviter (still
//     approved, still allowed to manage that role, still the owner of that restaurant), the switches, and Google's
//     eligibility for the role, inside the transaction that creates the account, so a half-made account is impossible;
//   - every create, resend and revoke, and the account an acceptance creates, leave an audit row.
import type { PoolClient } from "pg";
import { query, queryOne, withTransaction } from "@/lib/db";
import { recordAudit } from "@/lib/audit/record";
import { securityContext } from "@/lib/audit/security";
import { audit, recheckActor, Refusal, refuse, NOT_ALLOWED, NOT_FOUND, type AccountOutcome, type Actor } from "@/lib/auth/accounts";
import {
  can,
  canManageRole,
  creatableRolesFor,
  isAdminRolesEnabled,
  isRole,
  ROLE_SCOPE,
  type Permission,
  type Role,
} from "@/lib/auth/permissions";
import { isGoogleConfigured, mayUseGoogle, platformDomainAllows } from "@/lib/auth/google/config";
import { encryptSecret, randomToken, sha256Hex } from "@/lib/auth/google/crypto";
import { recordAttempt, retryAfterSeconds } from "@/lib/auth/rate-limit";
import { readPlanAccess } from "@/lib/plans/subscription";

export const INVITE_DAYS = 7;
export const INVITABLE_ROLES = ["restaurant-admin", "platform-admin"] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

/** The permission an inviter must hold to invite each role. */
const INVITE_PERMISSION: Record<InvitableRole, Permission> = {
  "restaurant-admin": "restaurant-admin:manage",
  "platform-admin": "platform-admin:manage",
};

export const isInvitableRole = (role: unknown): role is InvitableRole =>
  typeof role === "string" && (INVITABLE_ROLES as readonly string[]).includes(role);

/** Lower case and trimmed; null when it cannot be an e-mail address. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email)) return null;
  return email;
}

/** The roles this actor can invite right now: switched on, Google open for the role, permitted and manageable. */
export function invitableRolesFor(actorRole: string | null | undefined): InvitableRole[] {
  if (!isGoogleConfigured() || !isAdminRolesEnabled() || !isRole(actorRole)) return [];
  const creatable = creatableRolesFor(actorRole);
  return INVITABLE_ROLES.filter(
    (role) => creatable.includes(role) && canManageRole(actorRole, role) && can(actorRole, INVITE_PERMISSION[role]) && mayUseGoogle(role),
  );
}

const flowSecret = (): string => process.env.OAUTH_FLOW_SECRET as string;

// --- the actor's side ----------------------------------------------------------------------------------------

export type InviteStatus = "open" | "accepted" | "revoked" | "expired";

export interface InviteRow {
  id: string;
  email: string;
  role: InvitableRole;
  status: InviteStatus;
  expiresAt: string;
  createdAt: string;
}

async function run<T extends object>(work: (client: PoolClient) => Promise<T>): Promise<AccountOutcome<T>> {
  try {
    return { ok: true, ...(await withTransaction(work)) };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, error: error.message };
    const code = (error as { code?: string }).code;
    if (code === "23505") return { ok: false, error: "This email already has an open invitation. Resend or revoke it instead." };
    if (code === "55P03") return { ok: false, error: "That invitation is being changed right now. Please try again." };
    console.error("[invites] failed:", (error as Error).message);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

const NOT_OPEN = "That invitation is no longer open";

/** Locks the invite if it is inside the actor's reach: their restaurant (or the platform) and a role they may manage. */
async function lockInvite(client: PoolClient, actor: Actor, inviteId: string) {
  if (!isRole(actor.role)) return refuse(NOT_ALLOWED);
  const { rows } = await client.query<{ id: string; email: string; role: string; business_id: string | null; status: string; live: boolean }>(
    `SELECT id, email, role, business_id, status, (expires_at > now()) AS live FROM user_invites WHERE id = $1 FOR UPDATE`,
    [inviteId],
  );
  const invite = rows[0];
  if (!invite || !isInvitableRole(invite.role)) return refuse(NOT_FOUND);
  const platformActor = ROLE_SCOPE[actor.role] === "platform";
  const inReach = platformActor ? invite.business_id === null : invite.business_id === actor.businessId;
  if (!inReach) return refuse(NOT_FOUND);
  if (!canManageRole(actor.role, invite.role) || !can(actor.role, INVITE_PERMISSION[invite.role])) return refuse(NOT_ALLOWED);
  return { ...invite, role: invite.role as InvitableRole };
}

async function queueDelivery(client: PoolClient, inviteId: string, token: string): Promise<void> {
  await client.query("DELETE FROM invite_deliveries WHERE invite_id = $1", [inviteId]); // an older mail carries a dead token
  await client.query("INSERT INTO invite_deliveries (invite_id, token_enc) VALUES ($1, $2)", [inviteId, encryptSecret(token, flowSecret())]);
}

/**
 * Every create and resend counts against the person sending and the address receiving, whatever happens next, so the
 * routes cannot be used to mail one address over and over or to try many addresses quickly. Null: go ahead.
 */
async function throttleInvites(actor: Actor, email: string | undefined): Promise<{ ok: false; error: string } | null> {
  const wait = Math.max(await retryAfterSeconds("invite_actor", actor.userId), email ? await retryAfterSeconds("invite_address", email) : 0);
  if (wait > 0) return { ok: false, error: `Too many invitations just now. Try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? "s" : ""}.` };
  await recordAttempt("invite_actor", actor.userId);
  if (email) await recordAttempt("invite_address", email);
  return null;
}

const expiryFromNow = () => new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000);

export async function createInvite(actor: Actor, input: { email: unknown; role: unknown }): Promise<AccountOutcome<{ id: string; email: string }>> {
  if (!isGoogleConfigured() || !isAdminRolesEnabled()) return { ok: false, error: "Invitations are not available yet" };
  const email = normalizeEmail(input.email);
  if (!email) return { ok: false, error: "Enter a valid email address" };
  if (!isInvitableRole(input.role)) return { ok: false, error: "Choose a valid role for this invitation" };
  const role = input.role;
  if (!invitableRolesFor(actor.role).includes(role)) return { ok: false, error: NOT_ALLOWED };
  const businessId = role === "restaurant-admin" ? actor.businessId : null;
  if (role === "restaurant-admin" && !businessId) return { ok: false, error: NOT_ALLOWED };

  const tooMany = await throttleInvites(actor, email);
  if (tooMany) return tooMany;

  const token = randomToken();
  return run(async (client) => {
    await recheckActor(client, actor);
    // Whether this address already has an account is nobody's business here: an owner must not be able to probe the
    // platform for who is registered. The answer is the same as for a new address ("sent"), and nothing is sent.
    const taken = await client.query("SELECT 1 FROM users WHERE lower(email) = $1", [email]);
    if (taken.rowCount) return { id: "", email };
    // Time-expired invites are closed first, so the one-open-per-email rule only ever sees live ones.
    await client.query(`UPDATE user_invites SET status = 'expired', updated_at = now() WHERE email = $1 AND status = 'open' AND expires_at <= now()`, [email]);
    const open = await client.query<{ business_id: string | null }>("SELECT business_id FROM user_invites WHERE email = $1 AND status = 'open'", [email]);
    if (open.rowCount) {
      // The sender's own open invitation is theirs to see and resend. Someone else's (another restaurant's) is not.
      if ((open.rows[0].business_id ?? null) !== (businessId ?? null)) return { id: "", email };
      refuse("This email already has an open invitation. Resend or revoke it instead.");
    }
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO user_invites (email, role, business_id, invited_by, token_hash, expires_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [email, role, businessId, actor.userId, sha256Hex(token), expiryFromNow()],
    );
    const id = rows[0].id;
    await queueDelivery(client, id, token);
    await audit(client, actor, { action: "invite_create", target: { id, label: email }, toRole: role });
    return { id, email };
  });
}

/** Sends a fresh link: the old one stops working. An invite that has run out of time is opened again for another 7 days. */
export async function resendInvite(actor: Actor, inviteId: string): Promise<AccountOutcome<{ id: string }>> {
  if (!isGoogleConfigured() || !isAdminRolesEnabled()) return { ok: false, error: "Invitations are not available yet" };
  const tooMany = await throttleInvites(actor, (await queryOne<{ email: string }>("SELECT email FROM user_invites WHERE id = $1", [inviteId]))?.email);
  if (tooMany) return tooMany;

  const token = randomToken();
  return run(async (client) => {
    await recheckActor(client, actor);
    const invite = await lockInvite(client, actor, inviteId);
    if (invite.status !== "open" && invite.status !== "expired") return refuse(NOT_OPEN);
    if (!invitableRolesFor(actor.role).includes(invite.role)) return refuse(NOT_ALLOWED);
    const taken = await client.query("SELECT 1 FROM users WHERE lower(email) = $1", [invite.email]);
    if (taken.rowCount) refuse("This invitation can no longer be sent. Revoke it.");
    await client.query(
      `UPDATE user_invites SET token_hash = $2, status = 'open', expires_at = $3, updated_at = now() WHERE id = $1`,
      [invite.id, sha256Hex(token), expiryFromNow()],
    );
    await queueDelivery(client, invite.id, token);
    await audit(client, actor, { action: "invite_resend", target: { id: invite.id, label: invite.email }, toRole: invite.role });
    return { id: invite.id };
  });
}

export async function revokeInvite(actor: Actor, inviteId: string): Promise<AccountOutcome<{ id: string }>> {
  return run(async (client) => {
    await recheckActor(client, actor);
    const invite = await lockInvite(client, actor, inviteId);
    if (invite.status !== "open") return refuse(NOT_OPEN);
    await client.query(`UPDATE user_invites SET status = 'revoked', updated_at = now() WHERE id = $1`, [invite.id]);
    await client.query("DELETE FROM invite_deliveries WHERE invite_id = $1", [invite.id]);
    await audit(client, actor, { action: "invite_revoke", target: { id: invite.id, label: invite.email }, toRole: invite.role });
    return { id: invite.id };
  });
}

/** The actor's invitations, newest first. A restaurant sees its own; the platform sees the platform-admin ones. */
export async function listInvites(actor: Actor): Promise<InviteRow[]> {
  if (!isRole(actor.role)) return [];
  const platform = ROLE_SCOPE[actor.role] === "platform";
  if (!platform && !actor.businessId) return [];
  const rows = await query<{ id: string; email: string; role: InvitableRole; status: InviteStatus; expires_at: string; created_at: string }>(
    `SELECT id, email, role,
            CASE WHEN status = 'open' AND expires_at <= now() THEN 'expired' ELSE status END AS status,
            expires_at, created_at
       FROM user_invites
      WHERE ${platform ? "business_id IS NULL" : "business_id = $1"}
      ORDER BY created_at DESC
      LIMIT 100`,
    platform ? [] : [actor.businessId],
  );
  return rows.map((r) => ({ id: r.id, email: r.email, role: r.role, status: r.status, expiresAt: r.expires_at, createdAt: r.created_at }));
}

// --- the invited person's side --------------------------------------------------------------------------------

export interface InvitePreview {
  id: string;
  email: string;
  role: InvitableRole;
  /** The restaurant's name, for a restaurant role. */
  businessName: string | null;
}

/** An open, live invite for this token, or null. Says nothing about why when there is none. */
export async function findOpenInvite(token: string): Promise<InvitePreview | null> {
  if (!token || token.length > 200) return null;
  const row = await queryOne<{ id: string; email: string; role: InvitableRole; business_name: string | null }>(
    `SELECT i.id, i.email, i.role,
            (SELECT p.business_name FROM business_information b JOIN user_profiles p ON p.id = b.user_id WHERE b.id = i.business_id) AS business_name
       FROM user_invites i
      WHERE i.token_hash = $1 AND i.status = 'open' AND i.expires_at > now()`,
    [sha256Hex(token)],
  );
  return row ? { id: row.id, email: row.email, role: row.role, businessName: row.business_name } : null;
}

/** What the login page can say when an invitation does not go through. */
export type InviteFailure = "invite_invalid" | "invite_email_mismatch" | "invite_unavailable" | "invite_plan" | "invite_account_exists" | "invite_google_in_use";

export type AcceptResult = { ok: true; userId: string; role: InvitableRole } | { ok: false; code: InviteFailure };

class InviteRefused extends Error {
  constructor(readonly code: InviteFailure) {
    super(code);
  }
}
const deny = (code: InviteFailure): never => {
  throw new InviteRefused(code);
};

/**
 * Turns an invitation into an account, in ONE transaction: the user (no password), the profile, the Google identity,
 * the accepted mark and the audit row, or nothing. Called with the Google account's verified e-mail and `sub`.
 * Two callbacks racing take the invite's row lock in turn; the second finds it accepted.
 */
export async function acceptInvite(input: { inviteId: string; subject: string; email: string; hostedDomain?: string; headers: Headers }): Promise<AcceptResult> {
  try {
    return await withTransaction(async (client): Promise<AcceptResult> => {
      const { rows } = await client.query<{ id: string; email: string; role: string; business_id: string | null; invited_by: string | null; status: string; live: boolean }>(
        `SELECT id, email, role, business_id, invited_by, status, (expires_at > now()) AS live FROM user_invites WHERE id = $1 FOR UPDATE`,
        [input.inviteId],
      );
      const invite = rows[0];
      if (!invite || invite.status !== "open" || !invite.live || !isInvitableRole(invite.role)) return deny("invite_invalid");
      const role = invite.role;
      if (normalizeEmail(input.email) !== invite.email) return deny("invite_email_mismatch");

      // The switches and Google's eligibility for the role, as they are now.
      if (!isGoogleConfigured() || !isAdminRolesEnabled() || !mayUseGoogle(role) || !platformDomainAllows(role, input.hostedDomain)) {
        return deny("invite_unavailable");
      }

      // The inviter, as they are now: still approved, still allowed to manage this role, still of this restaurant.
      const inviter = await client.query<{ id: string; role: string; status: string; owned: string | null; employer: string | null }>(
        `SELECT p.id, p.role, p.status, p.employer_business_id AS employer,
                (SELECT b.id FROM business_information b WHERE b.user_id = p.id) AS owned
           FROM user_profiles p WHERE p.id = $1 FOR SHARE OF p`,
        [invite.invited_by],
      );
      const by = inviter.rows[0];
      if (!by || by.status !== "approved" || !isRole(by.role) || !canManageRole(by.role, role) || !can(by.role, INVITE_PERMISSION[role])) {
        return deny("invite_unavailable");
      }
      const byBusiness = by.owned ?? by.employer ?? "";
      if (role === "restaurant-admin") {
        if (!invite.business_id || byBusiness !== invite.business_id) return deny("invite_unavailable");
        const owner = await client.query<{ status: string }>(
          `SELECT p.status FROM business_information b JOIN user_profiles p ON p.id = b.user_id WHERE b.id = $1`,
          [invite.business_id],
        );
        if (owner.rows[0]?.status !== "approved") return deny("invite_unavailable");
        // Restaurant admins are part of Premium: an invitation sent before a change of plan waits until it is again.
        if ((await readPlanAccess(invite.business_id, client, { lock: true })).plan !== "premium") return deny("invite_plan");
      } else if (ROLE_SCOPE[by.role as Role] !== "platform" || byBusiness !== "") {
        return deny("invite_unavailable");
      }

      // Only ever a NEW account, and a Google account that belongs to nobody yet.
      if ((await client.query("SELECT 1 FROM users WHERE lower(email) = $1", [invite.email])).rowCount) return deny("invite_account_exists");
      if ((await client.query("SELECT 1 FROM user_identities WHERE provider = 'google' AND provider_subject = $1", [input.subject])).rowCount) {
        return deny("invite_google_in_use");
      }

      const user = await client.query<{ id: string }>("INSERT INTO users (email, password_hash) VALUES ($1, NULL) RETURNING id", [invite.email]);
      const userId = user.rows[0].id;
      await client.query(
        `INSERT INTO user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id)
         VALUES ($1, $2, '', $3, 'approved', false, $4)`,
        [userId, invite.email, role, invite.business_id],
      );
      await client.query(
        `INSERT INTO user_identities (user_id, provider, provider_subject, email_at_link, last_sign_in_at) VALUES ($1, 'google', $2, $3, now())`,
        [userId, input.subject, invite.email],
      );
      await client.query(`UPDATE user_invites SET status = 'accepted', accepted_at = now(), accepted_user_id = $2, updated_at = now() WHERE id = $1`, [
        invite.id,
        userId,
      ]);
      await client.query("DELETE FROM invite_deliveries WHERE invite_id = $1", [invite.id]);
      await audit(
        client,
        { userId: by.id, role: by.role, businessId: byBusiness },
        { action: "create", target: { id: userId, label: invite.email }, toRole: role, detail: { via: "invite", invite: invite.id } },
      );
      // The security event is the new account's own and is written here, in the same transaction: the account exists exactly when this row does.
      await recordAudit(
        client,
        securityContext(input.headers, { id: userId, role, label: invite.email, businessId: invite.business_id }),
        { action: "auth.invite.accept", target: { type: "user", id: userId, label: invite.email }, detail: { role } },
      );
      return { ok: true, userId, role };
    });
  } catch (error) {
    if (error instanceof InviteRefused) return { ok: false, code: error.code };
    const e = error as { code?: string; constraint?: string };
    // Lost a race the checks above could not see: an account or identity appeared a moment ago. Nothing was created.
    if (e.code === "23505") return { ok: false, code: e.constraint?.includes("identities") ? "invite_google_in_use" : "invite_account_exists" };
    console.error("[invites] accept failed:", (error as Error).message);
    return { ok: false, code: "invite_unavailable" };
  }
}
