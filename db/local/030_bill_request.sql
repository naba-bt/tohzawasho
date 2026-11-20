-- 030_bill_request.sql
-- Asking for the bill (plan 7.4, 8.1, 9.1, 14.5). Phase 6, part 3. EXPAND step (plan 14.9, D29): two functions and
-- two triggers; table_sessions.bill_requested_at has existed since 017. The previous app version never sets it.
--
-- A table at an open session can tell the owner "we would like the bill". The request is one timestamp on the
-- session, and two rules about it live HERE so no code path can forget them:
--
--   it is announced      Setting bill_requested_at writes a 'bill' outbox row for the owner (no station), in
--                        the same statement, so the owner's screen, the repeating alarm and the owner's
--                        phones (push) all hear it, and a crash between "asked" and "told" loses nothing.
--                        The row's dedupe_key holds the time, so asking again after a withdrawal is a new
--                        announcement, while one request is only ever announced once.
--
--   ordering more        "Ordering more cancels the request" (plan 8.1). Any line that becomes pending on the
--   cancels it           session's order, from a phone, a waiter or the owner, clears the request: the table
--                        is not finished, so the bill the owner was asked for is not final.
--
-- It never changes the bill, never closes the table and never completes a payment: it only says "come here".
-- Paying still closes the session as before.
--
-- Safe to run again.

BEGIN;

CREATE OR REPLACE FUNCTION public.table_sessions_announce_bill() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.notification_outbox (business_id, kind, station, payload, dedupe_key)
  VALUES (
    NEW.business_id, 'bill', NULL,
    jsonb_build_object('session_id', NEW.id, 'table_id', NEW.table_id),
    'bill:' || NEW.id || ':' || floor(extract(epoch FROM NEW.bill_requested_at) * 1000)::bigint
  )
  ON CONFLICT (dedupe_key) DO NOTHING;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS table_sessions_announce_bill ON public.table_sessions;
CREATE TRIGGER table_sessions_announce_bill
  AFTER UPDATE OF bill_requested_at ON public.table_sessions
  FOR EACH ROW
  WHEN (NEW.bill_requested_at IS NOT NULL AND OLD.bill_requested_at IS DISTINCT FROM NEW.bill_requested_at)
  EXECUTE FUNCTION public.table_sessions_announce_bill();

CREATE OR REPLACE FUNCTION public.order_items_clear_bill_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.table_sessions
     SET bill_requested_at = NULL
   WHERE order_id = NEW.order_id AND business_id = NEW.business_id AND bill_requested_at IS NOT NULL;
  RETURN NULL;
END;
$$;

-- A line becomes pending: inserted pending, or a held line accepted (two triggers, because a WHEN condition
-- cannot read OLD on an insert). An Undo that puts a started line back to pending also counts as "more to
-- make", which is the safe reading: the owner is not asked to bring a bill for a table still being served.
DROP TRIGGER IF EXISTS order_items_clear_bill_request_insert ON public.order_items;
CREATE TRIGGER order_items_clear_bill_request_insert
  AFTER INSERT ON public.order_items
  FOR EACH ROW WHEN (NEW.status = 'pending')
  EXECUTE FUNCTION public.order_items_clear_bill_request();

DROP TRIGGER IF EXISTS order_items_clear_bill_request_update ON public.order_items;
CREATE TRIGGER order_items_clear_bill_request_update
  AFTER UPDATE OF status ON public.order_items
  FOR EACH ROW WHEN (NEW.status = 'pending' AND OLD.status IS DISTINCT FROM 'pending')
  EXECUTE FUNCTION public.order_items_clear_bill_request();

COMMIT;
