-- 054_reauth.sql
-- Phase 4: "confirm with Google" for an account that has no password (the owner or admin who has moved to Google
-- cannot type a password when the app asks for one before a sensitive change). EXPAND step: one nullable column and a
-- wider purpose list; nothing existing changes meaning.
--
--   sessions.reauthed_at   when the person last confirmed with Google in THIS session. A sensitive action accepts a
--                          confirmation from the last 10 minutes (lib/auth/reauth.ts); a new session starts without one.
--   oauth_flows.purpose    gains 'reauth'. Like 'link', a reauth flow names the signed-in account it is for.
--   account_audit_log      wider action list: recovery (an operator re-opened an account, see scripts/operator-recover.mjs).
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS reauthed_at timestamptz;

ALTER TABLE public.oauth_flows DROP CONSTRAINT IF EXISTS oauth_flows_purpose_check;
ALTER TABLE public.oauth_flows
  ADD CONSTRAINT oauth_flows_purpose_check CHECK (purpose IN ('sign-in', 'link', 'invite', 'signup', 'reauth'));
ALTER TABLE public.oauth_flows DROP CONSTRAINT IF EXISTS oauth_flows_reauth_needs_user;
ALTER TABLE public.oauth_flows
  ADD CONSTRAINT oauth_flows_reauth_needs_user CHECK (purpose <> 'reauth' OR user_id IS NOT NULL);

ALTER TABLE public.account_audit_log DROP CONSTRAINT IF EXISTS account_audit_log_action_check;
ALTER TABLE public.account_audit_log
  ADD CONSTRAINT account_audit_log_action_check
  CHECK (action IN ('create','remove','role_change','employer_change','password_reset','username_change','invite_create','invite_revoke','invite_resend','recovery'));

COMMIT;
