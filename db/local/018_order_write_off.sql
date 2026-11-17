-- 018_order_write_off.sql
-- Unpaid tabs the owner clears so the next party can order, and the table sessions that follow
-- payments, QR replacement and empty tabs (plan 7.4, 14.4). Phase 5a, part 3.
--
-- EXPAND step (plan 14.9, D29): a wider status check, three nullable columns, and triggers. The
-- previous app version writes only 'pending' and 'completed', which stay valid. 'written_off' is
-- written only by customer ordering, which stays off until a restaurant switches it on, and only once
-- the payment guards of phase 2a (which refuse anything that is not 'pending') are the rollback target.
--
-- A written-off order is not 'pending', so it frees the table (the one-open-order index) and drops out
-- of every queue; it is not 'completed', so revenue, receipts and payment history never see it.
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_payment_status_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_payment_status_check
  CHECK (payment_status = ANY (ARRAY['pending','completed','written_off']));

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS written_off_at timestamptz,
  ADD COLUMN IF NOT EXISTS written_off_by uuid REFERENCES public.users(id),
  ADD COLUMN IF NOT EXISTS write_off_reason text;

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_write_off_fields_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_write_off_fields_check CHECK (
  payment_status <> 'written_off'
  OR (written_off_at IS NOT NULL AND write_off_reason IS NOT NULL AND write_off_reason IN ('owner','new_party','empty')));

-- When did this open session become empty (no non-cancelled lines on the table's open tab)? Null when
-- it is not empty. Counted from the last cancellation, or from the first send if nothing was ever live.
-- A tab whose JSON lines and line rows disagree (the previous app version wrote it after the rows were
-- made, plan 14.9) is never called empty: nobody can tell what is on it until it is re-synced.
CREATE OR REPLACE FUNCTION public.table_session_empty_since(s public.table_sessions)
RETURNS timestamptz LANGUAGE sql STABLE AS $fn$
  SELECT CASE
           WHEN s.status = 'open' AND s.first_sent_at IS NOT NULL AND o.id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM public.order_items i WHERE i.order_id = o.id AND i.status <> 'cancelled')
                AND o.agrees
           THEN coalesce((SELECT max(i.cancelled_at) FROM public.order_items i WHERE i.order_id = o.id), s.first_sent_at)
         END
    FROM (SELECT 1) one
    LEFT JOIN LATERAL (
      SELECT id, public.order_lines_fingerprint_json(items) = public.order_lines_fingerprint_rows(id) AS agrees
        FROM public.orders
       WHERE business_id = s.business_id AND table_id = s.table_id AND payment_status = 'pending' LIMIT 1) o ON true
$fn$;

-- Why has this session run out, if it has? 'closed' for one that is already closed. A draft and an
-- awaiting-staff session follow the draft rules; an open one is idle after session_idle_minutes, or
-- empty (no live lines) for empty_session_minutes without activity or empty_session_max_minutes in
-- total, whichever comes first. A draft is never "empty": it has no lines by design.
CREATE OR REPLACE FUNCTION public.table_session_expiry_reason(s public.table_sessions)
RETURNS text LANGUAGE sql STABLE AS $fn$
  SELECT CASE s.status
    WHEN 'closed' THEN 'closed'
    WHEN 'open' THEN
      CASE
        WHEN now() > s.last_activity_at + make_interval(mins => coalesce(bs.session_idle_minutes, 120)) THEN 'idle'
        WHEN es.t IS NOT NULL AND (
               now() > s.last_activity_at + make_interval(mins => coalesce(bs.empty_session_minutes, 10))
            OR now() > es.t + make_interval(mins => coalesce(bs.empty_session_max_minutes, 30))) THEN 'empty_timeout'
      END
    ELSE
      CASE
        WHEN now() > s.last_activity_at + make_interval(mins => coalesce(bs.draft_idle_minutes, 30))
          OR now() > s.opened_at + make_interval(mins => coalesce(bs.draft_max_minutes, 60)) THEN 'draft_ended'
      END
  END
  FROM (SELECT 1) one
  LEFT JOIN public.business_settings bs ON bs.business_id = s.business_id
  LEFT JOIN LATERAL (SELECT public.table_session_empty_since(s) AS t) es ON true
$fn$;

CREATE OR REPLACE FUNCTION public.table_session_expired(s public.table_sessions)
RETURNS boolean LANGUAGE sql STABLE AS $fn$
  SELECT public.table_session_expiry_reason(s) IS NOT NULL
$fn$;

-- Payment ends the table's ordering (plan 7.4): when an order becomes 'completed', the open session
-- of that table closes as 'paid', names and all. A draft or awaiting session at the table belongs to a
-- NEW party over an old tab and is left alone. Closing never completes anything; this only follows it.
CREATE OR REPLACE FUNCTION public.orders_close_session_on_payment()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  UPDATE public.table_sessions
     SET status = 'closed', closed_at = now(), close_reason = 'paid'
   WHERE table_id = NEW.table_id AND business_id = NEW.business_id AND status = 'open';
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS orders_close_session_on_payment ON public.orders;
CREATE TRIGGER orders_close_session_on_payment
  AFTER UPDATE OF payment_status ON public.orders
  FOR EACH ROW WHEN (NEW.payment_status = 'completed' AND OLD.payment_status <> 'completed')
  EXECUTE FUNCTION public.orders_close_session_on_payment();

-- Moving an open tab to another table moves its session with it (plan 7.4): members are bound to the
-- session, not to the table id, so they keep working and the header shows the new table number. A
-- draft or awaiting session that someone started at the table the tab moves INTO is closed first (that
-- party never got a table), and the one-live-session index could not hold both. Done on the order's
-- own table_id so the existing switch-table action, and anything else that moves an order, is covered.
CREATE OR REPLACE FUNCTION public.orders_move_session_with_table()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  moving uuid;
BEGIN
  SELECT id INTO moving FROM public.table_sessions
   WHERE table_id = OLD.table_id AND business_id = NEW.business_id AND status = 'open';
  IF moving IS NULL THEN
    RETURN NEW;
  END IF;
  UPDATE public.table_sessions
     SET status = 'closed', closed_at = now(), close_reason = 'owner_reset'
   WHERE table_id = NEW.table_id AND status IN ('draft','awaiting_staff','open');
  UPDATE public.table_sessions SET table_id = NEW.table_id WHERE id = moving;
  UPDATE public.table_session_devices SET table_id = NEW.table_id WHERE session_id = moving;
  UPDATE public.table_access_requests SET table_id = NEW.table_id WHERE session_id = moving;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS orders_move_session_with_table ON public.orders;
CREATE TRIGGER orders_move_session_with_table
  AFTER UPDATE OF table_id ON public.orders
  FOR EACH ROW WHEN (OLD.table_id IS DISTINCT FROM NEW.table_id AND NEW.payment_status = 'pending')
  EXECUTE FUNCTION public.orders_move_session_with_table();

-- Replacing or archiving a table's QR closes its live session (plan 7.4): members are cleared, the tab
-- stays. Done in the database so the table screens and anything that edits a table cannot forget it.
CREATE OR REPLACE FUNCTION public.restaurant_tables_close_session()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  UPDATE public.table_sessions
     SET status = 'closed', closed_at = now(), close_reason = 'table_replaced'
   WHERE table_id = NEW.id AND status IN ('draft','awaiting_staff','open');
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS restaurant_tables_close_session ON public.restaurant_tables;
CREATE TRIGGER restaurant_tables_close_session
  AFTER UPDATE ON public.restaurant_tables
  FOR EACH ROW WHEN (
    OLD.public_token IS DISTINCT FROM NEW.public_token
    OR (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
    OR (OLD.is_active IS DISTINCT FROM NEW.is_active AND NEW.is_active IS NOT TRUE))
  EXECUTE FUNCTION public.restaurant_tables_close_session();

COMMIT;
