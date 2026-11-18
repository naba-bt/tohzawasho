-- 022_session_notify.sql
-- Change signals for table sessions (plan 14.6). Phase 5a, part 7.
--
-- EXPAND step (plan 14.9, D29): one function and five triggers. Nothing existing changes and the previous
-- app version ignores the new channel.
--
-- The signal is ids only, and only the three that route it: what changed (the table name), the restaurant
-- and the table. It carries no row id, no name and no content, so it can never leak anything, and identical
-- signals inside one transaction collapse into one (pg_notify de-duplicates the same channel and payload).
-- A screen that hears it asks the server again, and the server checks the cookie or the session first.
--
-- Which changes signal:
--   table_sessions         a new session, or a change of status, captain, bill request or tab. NOT
--                          last_activity_at, which moves on every tap and would make the screens refetch
--                          each other forever.
--   table_session_devices  a new browser, or a change of role, name, number or block. NOT last_seen_at.
--   table_access_requests  a new request, or a change of status.
--   basket_items           any change of the shared list (customers only; staff screens ignore it).
--   order_items            any change of a line (status, cancel, a new line).
--
-- Also here, because the order view needs it: which session a resumed session continues.
--   table_sessions.resumed_from  set by a resume (the idle-closed session it picked up). One party can span
--                                several sessions; the member's order view follows this link back to show
--                                everything the party sent, and nothing a different party sent over the
--                                same unpaid tab. Null for every other session.
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.table_sessions
  ADD COLUMN IF NOT EXISTS resumed_from uuid REFERENCES public.table_sessions(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.notify_session_change() RETURNS trigger AS $$
DECLARE
  j jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  biz uuid := (j->>'business_id')::uuid;
  tbl uuid;
BEGIN
  IF TG_TABLE_NAME = 'basket_items' THEN
    SELECT table_id INTO tbl FROM public.table_sessions WHERE id = (j->>'session_id')::uuid;
  ELSIF TG_TABLE_NAME = 'order_items' THEN
    SELECT table_id INTO tbl FROM public.orders WHERE id = (j->>'order_id')::uuid;
  ELSE
    tbl := (j->>'table_id')::uuid;
  END IF;
  -- A row of a table that is going away has no one left to tell.
  IF biz IS NULL OR tbl IS NULL THEN RETURN NULL; END IF;
  PERFORM pg_notify(
    'session_changes',
    json_build_object('kind', TG_TABLE_NAME, 'business_id', biz, 'table_id', tbl)::text
  );
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS table_sessions_notify_change ON public.table_sessions;
CREATE TRIGGER table_sessions_notify_change
  AFTER INSERT OR UPDATE OF status, captain_device_id, bill_requested_at, order_id ON public.table_sessions
  FOR EACH ROW EXECUTE FUNCTION public.notify_session_change();

DROP TRIGGER IF EXISTS table_session_devices_notify_change ON public.table_session_devices;
CREATE TRIGGER table_session_devices_notify_change
  AFTER INSERT OR UPDATE OF session_id, role, nickname, guest_number, blocked_until ON public.table_session_devices
  FOR EACH ROW EXECUTE FUNCTION public.notify_session_change();

DROP TRIGGER IF EXISTS table_access_requests_notify_change ON public.table_access_requests;
CREATE TRIGGER table_access_requests_notify_change
  AFTER INSERT OR UPDATE OF status ON public.table_access_requests
  FOR EACH ROW EXECUTE FUNCTION public.notify_session_change();

DROP TRIGGER IF EXISTS basket_items_notify_change ON public.basket_items;
CREATE TRIGGER basket_items_notify_change
  AFTER INSERT OR UPDATE OR DELETE ON public.basket_items
  FOR EACH ROW EXECUTE FUNCTION public.notify_session_change();

DROP TRIGGER IF EXISTS order_items_notify_change ON public.order_items;
CREATE TRIGGER order_items_notify_change
  AFTER INSERT OR UPDATE OR DELETE ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.notify_session_change();

COMMIT;
