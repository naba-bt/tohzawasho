-- 055_account_recovery.sql
-- Phase 4: recovering an owner, admin or platform account that cannot sign in any more (the Google account was lost,
-- changed or compromised, and the password is off). A person with server access runs scripts/operator-recover.mjs after
-- checking who is asking; it ends the account's sessions and prints a one-hour link. Opening that link and signing in
-- with the Google account the person wants to use from now on REPLACES the account's Google identity. EXPAND step: a new
-- table and wider CHECKs only; the previous app version never reads them.
--
--   account_recoveries  one row per issued link: a hash of the token (never the token), who asked to verify what
--                       (reason, verified_by, operator), and when it was used or withdrawn. One live link per account.
--   oauth_flows         gains recovery_id and the 'recover' purpose.
--
-- Safe to run again.

BEGIN;

CREATE TABLE IF NOT EXISTS public.account_recoveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  reason text NOT NULL,
  verified_by text NOT NULL,
  operator text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS account_recoveries_one_live_per_user ON public.account_recoveries (user_id) WHERE used_at IS NULL AND revoked_at IS NULL;

ALTER TABLE public.oauth_flows ADD COLUMN IF NOT EXISTS recovery_id uuid REFERENCES public.account_recoveries(id) ON DELETE CASCADE;
ALTER TABLE public.oauth_flows DROP CONSTRAINT IF EXISTS oauth_flows_purpose_check;
ALTER TABLE public.oauth_flows
  ADD CONSTRAINT oauth_flows_purpose_check CHECK (purpose IN ('sign-in', 'link', 'invite', 'signup', 'reauth', 'recover'));
ALTER TABLE public.oauth_flows DROP CONSTRAINT IF EXISTS oauth_flows_recover_needs_recovery;
ALTER TABLE public.oauth_flows
  ADD CONSTRAINT oauth_flows_recover_needs_recovery CHECK (purpose <> 'recover' OR recovery_id IS NOT NULL);

COMMIT;
