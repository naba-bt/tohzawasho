-- 047_google_identities.sql
-- Google sign-in, phase 3a of docs/plans/rbac-google-oauth-and-roles.md: linking a Google account to an existing
-- account and signing in with it. Nothing here changes what any existing row means.
--
-- EXPAND step: two new tables and a wider CHECK on auth_attempts, so the previous app version runs unchanged
-- (it never reads the new tables, and it only writes the old attempt kinds). Nothing uses these tables until
-- GOOGLE_LOGIN_ENABLED is on.
--
--   user_identities  one row per linked Google account. The account is found by Google's stable user id
--                    (`sub`), never by e-mail, so a changed or reused e-mail cannot take over an account.
--                    One Google identity per account, and one account per Google identity.
--   oauth_flows      one row per sign-in/link attempt in flight: the hashed `state`, a hash of the browser-binding
--                    cookie, the nonce and the PKCE verifier (encrypted), a 10 minute expiry and a one-use mark.
--                    `invite` and `signup` are allowed purposes already, so phase 3b needs no change to this table.
--
-- users.password_hash stays NOT NULL: 3a only links accounts that already have a password. It becomes nullable in
-- 3b, after authenticate() rejects a null hash.
--
-- Safe to run again.

BEGIN;

CREATE TABLE IF NOT EXISTS public.user_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('google')),
  provider_subject text NOT NULL,
  email_at_link text NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now(),
  last_sign_in_at timestamptz,
  CONSTRAINT user_identities_subject_key UNIQUE (provider, provider_subject),
  CONSTRAINT user_identities_user_provider_key UNIQUE (user_id, provider)
);

CREATE TABLE IF NOT EXISTS public.oauth_flows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state_hash text NOT NULL UNIQUE,
  browser_hash text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('sign-in', 'link', 'invite', 'signup')),
  user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  nonce text NOT NULL,
  code_verifier_enc text NOT NULL,
  next_path text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  -- a link flow always names the local account it is for
  CONSTRAINT oauth_flows_link_needs_user CHECK (purpose <> 'link' OR user_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS oauth_flows_expires_idx ON public.oauth_flows (expires_at);

-- Rate limits for the two Google routes and for sending invitations use the same table as sign-in (lib/auth/rate-limit.ts).
ALTER TABLE public.auth_attempts DROP CONSTRAINT IF EXISTS auth_attempts_kind_check;
ALTER TABLE public.auth_attempts
  ADD CONSTRAINT auth_attempts_kind_check
  CHECK (kind IN ('login_ip', 'login_account', 'reset_account', 'google_start_ip', 'google_callback_ip', 'invite_actor', 'invite_address'));

COMMIT;
