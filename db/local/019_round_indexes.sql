-- 019_round_indexes.sql
-- Two indexes for the customer's later rounds (plan 7.10, 7.5). Phase 5a, part 4.
--
-- EXPAND step (plan 14.9, D29): indexes only; nothing existing changes and the previous app version
-- never notices them.
--   order_submissions (session_id, created_at)   "40 sends per table per hour" counts a session's
--                                                 submissions on every send
--   table_access_requests (session_id) pending   every customer read looks for a large order that has
--                                                 run out; only pending requests are ever looked for
--
-- Safe to run again.

BEGIN;

CREATE INDEX IF NOT EXISTS order_submissions_session_created_idx
  ON public.order_submissions (session_id, created_at) WHERE session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS table_access_requests_session_pending_idx
  ON public.table_access_requests (session_id) WHERE status = 'pending';

COMMIT;
