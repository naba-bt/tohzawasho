-- 045_account_audit.sql
-- Two safety nets for account changes (plan phase 2, items 4 and 5). New table and trigger only; no
-- existing row or column changes, so the previous app version runs unchanged.
--
-- 1. account_audit_log: who changed which account, and how. Written by lib/auth/accounts.ts in the same
--    transaction as the change. It keeps no foreign keys on purpose: the history must survive the
--    deletion of the account it describes, and of the person who did it.
--
-- 2. user_profiles_end_sessions: when an account's role or restaurant changes, every session of that account
--    ends. Done in the database so that no code path, old or new, can change a role and leave the user
--    signed in with the old view of the app.
--
-- Safe to run again.

BEGIN;

CREATE TABLE IF NOT EXISTS public.account_audit_log (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at            timestamptz NOT NULL DEFAULT now(),
  actor_id      uuid,
  actor_role    text,
  action        text NOT NULL CHECK (action IN ('create','remove','role_change','employer_change','password_reset','username_change')),
  target_id     uuid NOT NULL,
  target_label  text,
  business_id   uuid,
  from_role     text,
  to_role       text,
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS account_audit_log_business_idx ON public.account_audit_log (business_id, at DESC);
CREATE INDEX IF NOT EXISTS account_audit_log_target_idx ON public.account_audit_log (target_id, at DESC);

CREATE OR REPLACE FUNCTION public.end_sessions_on_role_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.sessions WHERE user_id = NEW.id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS user_profiles_end_sessions ON public.user_profiles;
CREATE TRIGGER user_profiles_end_sessions
  AFTER UPDATE OF role, employer_business_id ON public.user_profiles
  FOR EACH ROW
  WHEN (OLD.role IS DISTINCT FROM NEW.role OR OLD.employer_business_id IS DISTINCT FROM NEW.employer_business_id)
  EXECUTE FUNCTION public.end_sessions_on_role_change();

COMMIT;
