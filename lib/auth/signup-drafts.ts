// lib/auth/signup-drafts.ts
// Signing up a new restaurant with Google (plan decision D7). The form comes first and is saved as a DRAFT
// (signup_requests.status = 'draft', db/local/053_signup_drafts.sql); then "Continue with Google" confirms the e-mail and turns the draft
// into the real, pending request together with the owner account, in one transaction.
//
//   - a draft can only be finished by the browser that filled the form: the secret is in an httpOnly cookie and only its
//     hash is stored, so knowing a draft's id or e-mail is not enough to attach a Google account to it;
//   - the Google account must have the VERIFIED e-mail the form was filled in with;
//   - it only ever creates a NEW account (an e-mail that has one is told to sign in), as `restaurant-owner` with status
//     'pending' and no session: nothing opens until the super admin or a platform admin approves the request;
//   - a draft never reaches the review list (that reads 'pending') and cannot be approved.
import { query, withTransaction } from "@/lib/db";
import { isGoogleConfigured, mayUseGoogle } from "@/lib/auth/google/config";
import { randomToken, sha256Hex } from "@/lib/auth/google/crypto";
import { normalizeEmail } from "@/lib/auth/invites";

export const DRAFT_COOKIE = "tzs_signup_draft";
export const DRAFT_COOKIE_PATH = "/api/auth/google";
export const DRAFT_MINUTES = 30;

/** Whether this server lets a new restaurant sign up with Google (the switch is on and Google is open to owners). */
export const googleSignupAvailable = (): boolean => isGoogleConfigured() && mayUseGoogle("restaurant-owner");

export interface DraftInput {
  businessName: string;
  email: string;
  phoneNumber: string;
  businessLicenseUrl: string | null;
}

/** Saves the form as a draft. The secret goes to the browser's cookie; only its hash is stored. */
export async function createSignupDraft(input: DraftInput): Promise<{ id: string; secret: string } | { error: string }> {
  const email = normalizeEmail(input.email);
  if (!email) return { error: "Enter a valid email address" };
  const secret = randomToken();
  // Abandoned drafts are not kept. (A licence file uploaded for one is not deleted here.)
  await query(`DELETE FROM signup_requests WHERE status = 'draft' AND draft_expires_at < now() - interval '1 day'`);
  const rows = await query<{ id: string }>(
    `INSERT INTO signup_requests (business_name, email, phone_number, business_license_url, status, draft_hash, draft_expires_at)
     VALUES ($1, $2, $3, $4, 'draft', $5, now() + make_interval(mins => $6))
     RETURNING id`,
    [input.businessName.trim(), email, input.phoneNumber.trim(), input.businessLicenseUrl, sha256Hex(secret), DRAFT_MINUTES],
  );
  return { id: rows[0].id, secret };
}

/** `<id>.<secret>` as held in the cookie. */
export const draftCookieValue = (id: string, secret: string): string => `${id}.${secret}`;

export function parseDraftCookie(value: string | undefined): { id: string; secret: string } | null {
  if (!value) return null;
  const dot = value.indexOf(".");
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  const secret = value.slice(dot + 1);
  return /^[0-9a-f-]{36}$/i.test(id) && secret.length >= 20 && secret.length <= 100 ? { id, secret } : null;
}

/** The id of a live draft this browser's secret belongs to, or null. Used to start the Google flow. */
export async function findDraft(cookie: { id: string; secret: string } | null): Promise<string | null> {
  if (!cookie) return null;
  const rows = await query<{ id: string }>(
    `SELECT id FROM signup_requests
      WHERE id = $1 AND status = 'draft' AND user_id IS NULL AND draft_hash = $2 AND draft_expires_at > now()`,
    [cookie.id, sha256Hex(cookie.secret)],
  );
  return rows[0]?.id ?? null;
}

/** What the login page can say when a Google sign-up does not go through. */
export type SignupFailure = "signup_invalid" | "signup_email_mismatch" | "signup_account_exists" | "signup_google_in_use" | "signup_unavailable";

export type SignupResult = { ok: true } | { ok: false; code: SignupFailure };

class SignupRefused extends Error {
  constructor(readonly code: SignupFailure) {
    super(code);
  }
}
const deny = (code: SignupFailure): never => {
  throw new SignupRefused(code);
};

/**
 * Google came back for a draft. In ONE transaction: the draft is still live and this browser's, the verified e-mail is
 * the one on the form, nobody has that e-mail or that Google account yet; then the owner account (no password, status
 * 'pending'), its profile, the Google identity and the pending request exist, or nothing does.
 */
export async function confirmSignupWithGoogle(input: {
  signupId: string;
  cookie: { id: string; secret: string } | null;
  subject: string;
  email: string;
}): Promise<SignupResult> {
  if (!input.cookie || input.cookie.id !== input.signupId) return { ok: false, code: "signup_invalid" };
  try {
    await withTransaction(async (client) => {
      const { rows } = await client.query<{
        id: string; email: string; business_name: string; phone_number: string; business_license_url: string | null;
        status: string; user_id: string | null; draft_hash: string | null; live: boolean;
      }>(
        `SELECT id, email, business_name, phone_number, business_license_url, status, user_id, draft_hash, (draft_expires_at > now()) AS live
           FROM signup_requests WHERE id = $1 FOR UPDATE`,
        [input.signupId],
      );
      const draft = rows[0];
      if (!draft || draft.status !== "draft" || draft.user_id !== null || !draft.live || draft.draft_hash !== sha256Hex(input.cookie!.secret)) {
        return deny("signup_invalid");
      }
      if (normalizeEmail(input.email) !== draft.email) return deny("signup_email_mismatch");
      if (!googleSignupAvailable()) return deny("signup_unavailable");
      if ((await client.query("SELECT 1 FROM users WHERE lower(email) = $1", [draft.email])).rowCount) return deny("signup_account_exists");
      if ((await client.query("SELECT 1 FROM user_identities WHERE provider = 'google' AND provider_subject = $1", [input.subject])).rowCount) {
        return deny("signup_google_in_use");
      }

      const user = await client.query<{ id: string }>("INSERT INTO users (email, password_hash) VALUES ($1, NULL) RETURNING id", [draft.email]);
      const userId = user.rows[0].id;
      await client.query(
        `INSERT INTO user_profiles (id, business_name, phone_number, business_license_url, role, status)
         VALUES ($1, $2, $3, $4, 'restaurant-owner', 'pending')`,
        [userId, draft.business_name, draft.phone_number, draft.business_license_url],
      );
      await client.query(`INSERT INTO user_identities (user_id, provider, provider_subject, email_at_link) VALUES ($1, 'google', $2, $3)`, [
        userId,
        input.subject,
        draft.email,
      ]);
      await client.query(
        `UPDATE signup_requests SET status = 'pending', user_id = $2, draft_hash = NULL, draft_expires_at = NULL, updated_at = now() WHERE id = $1`,
        [draft.id, userId],
      );
    });
    return { ok: true };
  } catch (error) {
    if (error instanceof SignupRefused) return { ok: false, code: error.code };
    const e = error as { code?: string; constraint?: string };
    if (e.code === "23505") return { ok: false, code: e.constraint?.includes("identities") ? "signup_google_in_use" : "signup_account_exists" };
    console.error("[signup] google confirmation failed:", (error as Error).message);
    return { ok: false, code: "signup_unavailable" };
  }
}
