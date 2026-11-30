-- 038_waiter_calls.sql
-- "Call a waiter" (docs/plans/staff-notifications-and-waiter-call.md, 5.4; PR 3).
--
-- EXPAND step: one column, three tables, functions and triggers. The previous app version never reads any of it, and a
-- 'waiter_call' outbox row is announced by its worker to the screens, which ignore a kind they do not know.
--
--   business_settings.waiter_call_enabled   the owner's switch (Settings). Off by default. Independent of ordering
--                                            from phones: a restaurant without it is where guests need this most.
--
--   waiter_calls             one row per call: which table, open -> acknowledged ("On my way") -> done, or cancelled
--                            (every phone on it left), or expired (nobody answered in 10 minutes, or nobody pressed
--                            Done 15 minutes after On my way), or closed when the owner resets or archives the table or
--                            switches calls off. ONE open call per table (a partial unique index): a second phone at
--                            the table joins it instead of making another.
--
--   waiter_call_callers      which phones are on a call NOW, by the hash of the phone's call key (never a name).
--                            A phone that cancels gets left_at; calling again later sets rejoined_at and clears it.
--
--   waiter_call_requests     what each request got, written ONCE and never changed (a trigger refuses updates):
--                            the phone's key, its request id, call or cancel, the call and the outcome. A retry of a
--                            request whose answer was lost finds its row and gets the same answer, so it can never
--                            make a second call or undo a later cancel or rejoin.
--
-- A call is announced (push to the owner's and waiters' phones, and the staff screens) by a trigger on insert, like a
-- request (037). Every change of a call's status signals session_changes with its table, so the staff screens and the
-- guest's phone update at once. The tick expires calls and prunes history older than 7 days.
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.business_settings ADD COLUMN IF NOT EXISTS waiter_call_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.waiter_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id) ON DELETE CASCADE,
  table_id uuid NOT NULL REFERENCES public.restaurant_tables(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'done', 'cancelled', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Nobody answered by then: the call ends and the guest is told to call again or wave.
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  acknowledged_at timestamptz,
  acknowledged_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  closed_at timestamptz,
  closed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  close_reason text CHECK (close_reason IN
    ('done', 'guests_cancelled', 'unanswered', 'auto_closed', 'table_reset', 'table_archived', 'switched_off')),
  CONSTRAINT waiter_calls_closed_has_reason CHECK ((status IN ('open', 'acknowledged')) = (closed_at IS NULL AND close_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS waiter_calls_one_open_per_table
  ON public.waiter_calls (table_id) WHERE status IN ('open', 'acknowledged');
CREATE INDEX IF NOT EXISTS waiter_calls_business_open_idx
  ON public.waiter_calls (business_id) WHERE status IN ('open', 'acknowledged');
CREATE INDEX IF NOT EXISTS waiter_calls_table_created_idx ON public.waiter_calls (table_id, created_at DESC);
CREATE INDEX IF NOT EXISTS waiter_calls_closed_idx ON public.waiter_calls (closed_at) WHERE closed_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.waiter_call_callers (
  call_id uuid NOT NULL REFERENCES public.waiter_calls(id) ON DELETE CASCADE,
  key_hash text NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  rejoined_at timestamptz,
  PRIMARY KEY (call_id, key_hash)
);
CREATE INDEX IF NOT EXISTS waiter_call_callers_key_idx ON public.waiter_call_callers (key_hash);

CREATE TABLE IF NOT EXISTS public.waiter_call_requests (
  id bigserial PRIMARY KEY,
  table_id uuid NOT NULL REFERENCES public.restaurant_tables(id) ON DELETE CASCADE,
  key_hash text NOT NULL,
  client_request_id text NOT NULL CHECK (length(client_request_id) BETWEEN 8 AND 64),
  action text NOT NULL CHECK (action IN ('call', 'cancel')),
  call_id uuid REFERENCES public.waiter_calls(id) ON DELETE CASCADE,
  outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT waiter_call_requests_once UNIQUE (key_hash, client_request_id)
);
CREATE INDEX IF NOT EXISTS waiter_call_requests_table_idx ON public.waiter_call_requests (table_id, created_at);

-- The request log is written once: an answer that could change would let a late retry undo what came after it.
CREATE OR REPLACE FUNCTION public.waiter_call_requests_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'waiter_call_requests rows are never changed';
END;
$$;
DROP TRIGGER IF EXISTS waiter_call_requests_frozen ON public.waiter_call_requests;
CREATE TRIGGER waiter_call_requests_frozen
  BEFORE UPDATE ON public.waiter_call_requests
  FOR EACH ROW EXECUTE FUNCTION public.waiter_call_requests_frozen();

-- A new call is announced to the owner's and the waiters' phones and screens (the outbox; 037 wakes the worker).
CREATE OR REPLACE FUNCTION public.waiter_calls_announce() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.notification_outbox (business_id, kind, station, payload, dedupe_key)
  VALUES (NEW.business_id, 'waiter_call', NULL, jsonb_build_object('call_id', NEW.id, 'table_id', NEW.table_id), 'waiter_call:' || NEW.id)
  ON CONFLICT (dedupe_key) DO NOTHING;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS waiter_calls_announce ON public.waiter_calls;
CREATE TRIGGER waiter_calls_announce
  AFTER INSERT ON public.waiter_calls
  FOR EACH ROW EXECUTE FUNCTION public.waiter_calls_announce();

-- Every change of a call is a session change of its table (022's function: ids only).
DROP TRIGGER IF EXISTS waiter_calls_notify_change ON public.waiter_calls;
CREATE TRIGGER waiter_calls_notify_change
  AFTER INSERT OR UPDATE OF status ON public.waiter_calls
  FOR EACH ROW EXECUTE FUNCTION public.notify_session_change();

-- Closing a table's or a restaurant's open calls, for the reasons below.
CREATE OR REPLACE FUNCTION public.close_waiter_calls(p_business uuid, p_table uuid, p_reason text) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.waiter_calls
     SET status = CASE WHEN p_reason IN ('unanswered', 'auto_closed') THEN 'expired' ELSE 'done' END,
         closed_at = now(), close_reason = p_reason
   WHERE business_id = p_business
     AND (p_table IS NULL OR table_id = p_table)
     AND status IN ('open', 'acknowledged');
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- The owner resets the table: whoever called is gone with the table's order.
CREATE OR REPLACE FUNCTION public.table_sessions_close_waiter_calls() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.close_waiter_calls(NEW.business_id, NEW.table_id, 'table_reset');
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS table_sessions_close_waiter_calls ON public.table_sessions;
CREATE TRIGGER table_sessions_close_waiter_calls
  AFTER UPDATE OF status ON public.table_sessions
  FOR EACH ROW WHEN (NEW.status = 'closed' AND OLD.status IS DISTINCT FROM 'closed' AND NEW.close_reason = 'owner_reset')
  EXECUTE FUNCTION public.table_sessions_close_waiter_calls();

-- The owner archives the table.
CREATE OR REPLACE FUNCTION public.restaurant_tables_close_waiter_calls() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.close_waiter_calls(NEW.business_id, NEW.id, 'table_archived');
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS restaurant_tables_close_waiter_calls ON public.restaurant_tables;
CREATE TRIGGER restaurant_tables_close_waiter_calls
  AFTER UPDATE OF is_active ON public.restaurant_tables
  FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active)
  EXECUTE FUNCTION public.restaurant_tables_close_waiter_calls();

-- The owner switches calls off.
CREATE OR REPLACE FUNCTION public.business_settings_close_waiter_calls() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.close_waiter_calls(NEW.business_id, NULL, 'switched_off');
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS business_settings_close_waiter_calls ON public.business_settings;
CREATE TRIGGER business_settings_close_waiter_calls
  AFTER UPDATE OF waiter_call_enabled ON public.business_settings
  FOR EACH ROW WHEN (OLD.waiter_call_enabled AND NOT NEW.waiter_call_enabled)
  EXECUTE FUNCTION public.business_settings_close_waiter_calls();

-- The tick: a call nobody answered in time ends ('unanswered'), and one somebody is on the way to but nobody pressed
-- Done for 15 minutes is closed ('auto_closed'). Decided in SQL, so a second instance cannot close one twice.
CREATE OR REPLACE FUNCTION public.expire_waiter_calls() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  a integer;
  b integer;
BEGIN
  UPDATE public.waiter_calls
     SET status = 'expired', closed_at = now(), close_reason = 'unanswered'
   WHERE status = 'open' AND expires_at <= now();
  GET DIAGNOSTICS a = ROW_COUNT;
  UPDATE public.waiter_calls
     SET status = 'expired', closed_at = now(), close_reason = 'auto_closed'
   WHERE status = 'acknowledged' AND acknowledged_at <= now() - interval '15 minutes';
  GET DIAGNOSTICS b = ROW_COUNT;
  RETURN a + b;
END;
$$;

-- History older than 7 days goes, a bounded amount per tick: closed calls (their callers and requests with them), and
-- refused requests that never had a call. A replay of a request older than that is treated as a new request.
CREATE OR REPLACE FUNCTION public.prune_waiter_calls(p_limit integer DEFAULT 1000) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  calls integer;
  refused integer;
BEGIN
  WITH old AS (
    SELECT id FROM public.waiter_calls WHERE closed_at < now() - interval '7 days' ORDER BY closed_at LIMIT p_limit
  ), gone AS (
    DELETE FROM public.waiter_calls c USING old WHERE c.id = old.id RETURNING 1
  )
  SELECT count(*) INTO calls FROM gone;
  WITH old AS (
    SELECT id FROM public.waiter_call_requests
     WHERE call_id IS NULL AND created_at < now() - interval '7 days' ORDER BY id LIMIT p_limit
  ), gone AS (
    DELETE FROM public.waiter_call_requests r USING old WHERE r.id = old.id RETURNING 1
  )
  SELECT count(*) INTO refused FROM gone;
  RETURN calls + refused;
END;
$$;

COMMIT;
