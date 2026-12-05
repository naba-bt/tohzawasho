-- 053_signup_drafts.sql
-- Phase 3b, Google sign-up for a new restaurant (decision D7: the form first, then "Continue with Google"). EXPAND
-- step: a wider status CHECK and two nullable columns on signup_requests; nothing existing changes meaning.
--
--   status 'draft'     the form was filled in and its licence uploaded, but Google has not confirmed the e-mail yet. A
--                      draft is NOT a request: every reader of signup_requests (the review list, approval) looks for
--                      'pending', so a draft never reaches an admin and can never be approved. It becomes 'pending' in
--                      the same transaction that creates the (pending) owner account.
--   draft_hash         sha256 of a random secret held in an httpOnly cookie in the browser that filled the form. Only
--                      that browser can finish the draft, whoever else knows its id or e-mail. Cleared on confirmation.
--   draft_expires_at   a draft can be finished for 30 minutes.
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.signup_requests ADD COLUMN IF NOT EXISTS draft_hash text;
ALTER TABLE public.signup_requests ADD COLUMN IF NOT EXISTS draft_expires_at timestamptz;

ALTER TABLE public.signup_requests DROP CONSTRAINT IF EXISTS signup_requests_status_check;
ALTER TABLE public.signup_requests
  ADD CONSTRAINT signup_requests_status_check CHECK (status IN ('pending', 'approved', 'rejected', 'draft'));

ALTER TABLE public.signup_requests DROP CONSTRAINT IF EXISTS signup_requests_draft_check;
ALTER TABLE public.signup_requests
  ADD CONSTRAINT signup_requests_draft_check CHECK (
    status <> 'draft' OR (draft_hash IS NOT NULL AND draft_expires_at IS NOT NULL AND user_id IS NULL)
  );

CREATE INDEX IF NOT EXISTS signup_requests_drafts_idx ON public.signup_requests (created_at) WHERE status = 'draft';

COMMIT;
