-- 049_user_invites.sql
-- Phase 3b of docs/plans/rbac-google-oauth-and-roles.md: inviting a restaurant admin (by the owner) or a platform
-- admin (by the super admin) to sign in with Google. EXPAND step: new tables and wider CHECKs only; no existing row
-- changes meaning and the previous app version never reads the new tables. Nothing uses them until
-- ADMIN_ROLES_ENABLED and GOOGLE_LOGIN_ENABLED are on.
--
--   user_invites      one row per invitation. The e-mail is stored normalised (lower case, trimmed). Only a HASH of the
--                     random token is stored. At most one OPEN invite per e-mail, enforced by a partial unique index
--                     (its predicate is `status = 'open'`, not a time: an invite that has run out of time is marked
--                     'expired' in the same transaction that issues its replacement). Resend replaces the token.
--   invite_deliveries the e-mail that carries an invite, as a retryable job written in the same transaction as the
--                     invite. The raw token has to be kept until the mail is sent (it is not recoverable from its
--                     hash), so it is stored ENCRYPTED and the row is deleted once sent, revoked, accepted or expired.
--   oauth_flows       gains invite_id and signup_id: the invite or signup request the flow was started for.
--   account_audit_log wider action list: invite_create, invite_revoke, invite_resend.
--
-- Safe to run again.

BEGIN;

CREATE TABLE IF NOT EXISTS public.user_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL CHECK (email = lower(btrim(email)) AND email <> ''),
  role text NOT NULL CHECK (role IN ('platform-admin', 'restaurant-admin')),
  -- empty for a platform role; the restaurant for a restaurant role. Always set by the server from the inviter.
  business_id uuid REFERENCES public.business_information(id) ON DELETE CASCADE,
  invited_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'revoked', 'expired')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  accepted_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  CONSTRAINT user_invites_scope_check CHECK (
    (role = 'platform-admin' AND business_id IS NULL) OR (role = 'restaurant-admin' AND business_id IS NOT NULL)
  ),
  CONSTRAINT user_invites_accepted_check CHECK ((status = 'accepted') = (accepted_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS user_invites_one_open_per_email ON public.user_invites (email) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS user_invites_business_idx ON public.user_invites (business_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.invite_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invite_id uuid NOT NULL REFERENCES public.user_invites(id) ON DELETE CASCADE,
  token_enc text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invite_deliveries_due_idx ON public.invite_deliveries (next_attempt_at) WHERE sent_at IS NULL;
CREATE INDEX IF NOT EXISTS invite_deliveries_invite_idx ON public.invite_deliveries (invite_id);

ALTER TABLE public.oauth_flows ADD COLUMN IF NOT EXISTS invite_id uuid REFERENCES public.user_invites(id) ON DELETE CASCADE;
ALTER TABLE public.oauth_flows ADD COLUMN IF NOT EXISTS signup_id uuid REFERENCES public.signup_requests(id) ON DELETE CASCADE;
ALTER TABLE public.oauth_flows DROP CONSTRAINT IF EXISTS oauth_flows_invite_needs_invite;
ALTER TABLE public.oauth_flows ADD CONSTRAINT oauth_flows_invite_needs_invite CHECK (purpose <> 'invite' OR invite_id IS NOT NULL);
ALTER TABLE public.oauth_flows DROP CONSTRAINT IF EXISTS oauth_flows_signup_needs_signup;
ALTER TABLE public.oauth_flows ADD CONSTRAINT oauth_flows_signup_needs_signup CHECK (purpose <> 'signup' OR signup_id IS NOT NULL);

ALTER TABLE public.account_audit_log DROP CONSTRAINT IF EXISTS account_audit_log_action_check;
ALTER TABLE public.account_audit_log
  ADD CONSTRAINT account_audit_log_action_check
  CHECK (action IN ('create','remove','role_change','employer_change','password_reset','username_change','invite_create','invite_revoke','invite_resend'));

COMMIT;
