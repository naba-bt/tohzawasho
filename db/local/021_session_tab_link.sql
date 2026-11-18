-- 021_session_tab_link.sql
-- Which tab a session belongs to, and a way to take back "resume" for everyone at a table (plan 7.4).
-- Phase 5a, part 5.
--
-- EXPAND step (plan 14.9, D29): two nullable columns, two functions, and a wider trigger function. The
-- previous app version never reads them.
--
--   table_sessions.order_id          the tab the session sat over, set when its first order is accepted and
--                                    carried into a resumed session. A resume is only for THIS tab: a tab
--                                    that was paid, written off or moved, and a different party's order at
--                                    the same table, are not it. Backfilled from the submissions of
--                                    sessions that already exist.
--   table_sessions.resume_revoked_at set when the owner resets the table or its QR is replaced or archived:
--                                    every earlier idle-closed session of that table loses its right to
--                                    resume ("no resume at all" after those, 7.4), including sessions that
--                                    only had members who were not restored by an earlier resume.
--
--   cancel_table_resume_requests(table)  cancels the table's pending resume requests (their names are
--                                        cleared by migration 020's trigger)
--   revoke_table_resume(table)           marks the table's idle-closed sessions revoked and cancels the
--                                        pending requests
--
-- The QR trigger (018) calls revoke_table_resume as well, so the table screens and anything that edits a
-- table cannot forget it.
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.table_sessions
  ADD COLUMN IF NOT EXISTS order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL;
ALTER TABLE public.table_sessions
  ADD COLUMN IF NOT EXISTS resume_revoked_at timestamptz;

-- sessions that already exist: the order their first accepted submission put its lines on
UPDATE public.table_sessions s
   SET order_id = x.order_id
  FROM (
    SELECT DISTINCT ON (session_id) session_id, order_id
      FROM public.order_submissions
     WHERE session_id IS NOT NULL AND order_id IS NOT NULL
     ORDER BY session_id, created_at
  ) x
 WHERE x.session_id = s.id AND s.order_id IS NULL;

CREATE OR REPLACE FUNCTION public.cancel_table_resume_requests(p_table uuid)
RETURNS void LANGUAGE sql AS $fn$
  UPDATE public.table_access_requests
     SET status = 'cancelled', decided_at = now()
   WHERE table_id = p_table AND kind = 'resume' AND status = 'pending';
$fn$;

CREATE OR REPLACE FUNCTION public.revoke_table_resume(p_table uuid)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  UPDATE public.table_sessions
     SET resume_revoked_at = now()
   WHERE table_id = p_table AND status = 'closed' AND close_reason = 'idle' AND resume_revoked_at IS NULL;
  PERFORM public.cancel_table_resume_requests(p_table);
END
$fn$;

-- Replacing or archiving a table's QR closes its live session (plan 7.4) and, now, takes back resume for the
-- idle-closed sessions that came before it.
CREATE OR REPLACE FUNCTION public.restaurant_tables_close_session()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  UPDATE public.table_sessions
     SET status = 'closed', closed_at = now(), close_reason = 'table_replaced'
   WHERE table_id = NEW.id AND status IN ('draft','awaiting_staff','open');
  PERFORM public.revoke_table_resume(NEW.id);
  RETURN NEW;
END
$fn$;

COMMIT;
