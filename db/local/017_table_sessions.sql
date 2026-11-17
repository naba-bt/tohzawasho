-- 017_table_sessions.sql
-- Table sessions for customer ordering (plan 7 and 14.3): a draft or open table, the browsers
-- (devices) admitted to it, the requests that ask the owner or the captain, the shared unsent list
-- and an audit trail. Phase 5a, part 1.
--
-- EXPAND step (plan 14.9, D29): new tables, new functions, nothing existing changes. The previous
-- app version never reads them. Nothing writes to them until customer ordering is switched on for a
-- restaurant (business_settings.customer_ordering_enabled, default off).
--
-- Two rules live in the database so no code path can forget them:
--   1. A session that becomes 'closed' loses every name, cancels its pending requests and deletes its
--      unsent list, in the same statement (trigger table_sessions_on_close). Names exist in one place,
--      table_session_devices.nickname.
--   2. "Expired" is computed on read from the settings (table_session_expired), so a session can be
--      logically over before the scheduler has closed it.
--
-- Safe to run again.

BEGIN;

CREATE TABLE IF NOT EXISTS public.table_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id) ON DELETE CASCADE,
  table_id uuid NOT NULL REFERENCES public.restaurant_tables(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('draft','awaiting_staff','open','closed')),
  start_mode text NOT NULL CHECK (start_mode IN ('staff_accept','location_auto')),
  captain_device_id uuid,
  bill_requested_at timestamptz,
  first_sent_at timestamptz,
  is_test boolean NOT NULL DEFAULT false,
  opened_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  close_reason text CHECK (close_reason IN
    ('paid','owner_closed','owner_reset','idle','empty_timeout','table_replaced','unpaid_walkout',
     'nobody_there','draft_ended','declined')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT table_sessions_closed_has_reason CHECK (status <> 'closed' OR close_reason IS NOT NULL)
);

-- One live session per table. Concurrent first Adds: the second insert fails and is told so.
CREATE UNIQUE INDEX IF NOT EXISTS table_sessions_one_live_per_table
  ON public.table_sessions (table_id) WHERE status IN ('draft','awaiting_staff','open');
CREATE INDEX IF NOT EXISTS table_sessions_table_created_idx
  ON public.table_sessions (table_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.table_session_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id) ON DELETE CASCADE,
  table_id uuid NOT NULL REFERENCES public.restaurant_tables(id) ON DELETE CASCADE,
  -- Set while a browser only asks to join too (role 'visitor'): its guest number belongs to the
  -- session, and closing the session clears its name like everyone's.
  session_id uuid REFERENCES public.table_sessions(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('captain','member','visitor','removed')),
  blocked_until timestamptz,
  nickname text CHECK (nickname IS NULL OR char_length(nickname) BETWEEN 1 AND 20),
  guest_number integer,
  verified_by text CHECK (verified_by IN ('owner','captain','draft_start','location')),
  -- who let this browser in: only the owner can remove a member the previous captain admitted (7.3)
  admitted_by_device uuid,
  location_result text CHECK (location_result IN ('near','away','unknown')),
  distance_bucket text,
  joined_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS table_session_devices_session_idx ON public.table_session_devices (session_id);
CREATE INDEX IF NOT EXISTS table_session_devices_table_idx ON public.table_session_devices (table_id);

CREATE TABLE IF NOT EXISTS public.table_access_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id) ON DELETE CASCADE,
  table_id uuid NOT NULL REFERENCES public.restaurant_tables(id) ON DELETE CASCADE,
  session_id uuid REFERENCES public.table_sessions(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.table_session_devices(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN
    ('first_order','join','unknown_location','large_order','far_send','takeover','resume')),
  submission_id uuid,
  payload_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','approved','declined','expired','cancelled')),
  expires_at timestamptz NOT NULL,
  decided_by uuid REFERENCES public.users(id),
  decided_by_device uuid,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- First answer wins: UPDATE ... WHERE id = $1 AND status = 'pending' AND expires_at > now(); zero rows
-- means "already answered or expired".
CREATE INDEX IF NOT EXISTS table_access_requests_pending_idx
  ON public.table_access_requests (business_id, status, expires_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS table_access_requests_table_created_idx
  ON public.table_access_requests (table_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.basket_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id) ON DELETE CASCADE,
  session_id uuid REFERENCES public.table_sessions(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.table_session_devices(id) ON DELETE CASCADE,
  menu_item_id uuid NOT NULL,
  size_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  note text CHECK (note IS NULL OR char_length(note) <= 200),
  version integer NOT NULL DEFAULT 1,
  consumed_by_submission_id uuid,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS basket_items_session_idx ON public.basket_items (session_id);

CREATE TABLE IF NOT EXISTS public.table_session_events (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL,
  session_id uuid,
  actor_user_id uuid,
  device_id uuid,
  kind text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,     -- never coordinates, never names
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS table_session_events_session_idx ON public.table_session_events (session_id);

-- Has this session's time run out? Draft and awaiting-staff sessions end after draft_idle_minutes
-- without activity or draft_max_minutes in total; an open one after session_idle_minutes without
-- activity. A missing settings row means the defaults. Closed counts as expired.
CREATE OR REPLACE FUNCTION public.table_session_expired(s public.table_sessions)
RETURNS boolean LANGUAGE sql STABLE AS $fn$
  SELECT CASE s.status
    WHEN 'closed' THEN true
    WHEN 'open' THEN
      now() > s.last_activity_at + make_interval(mins => coalesce(bs.session_idle_minutes, 120))
    ELSE
      now() > s.last_activity_at + make_interval(mins => coalesce(bs.draft_idle_minutes, 30))
      OR now() > s.opened_at + make_interval(mins => coalesce(bs.draft_max_minutes, 60))
  END
  FROM (SELECT 1) one
  LEFT JOIN public.business_settings bs ON bs.business_id = s.business_id
$fn$;

-- Whatever sets a session to 'closed' (the service, the scheduler, a manual fix) clears its names,
-- cancels what it was still waiting for and deletes its unsent list in the same statement.
CREATE OR REPLACE FUNCTION public.table_sessions_on_close()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  UPDATE public.table_session_devices SET nickname = NULL WHERE session_id = NEW.id AND nickname IS NOT NULL;
  UPDATE public.table_access_requests SET status = 'cancelled', decided_at = now()
   WHERE session_id = NEW.id AND status = 'pending';
  DELETE FROM public.basket_items WHERE session_id = NEW.id;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS table_sessions_on_close ON public.table_sessions;
CREATE TRIGGER table_sessions_on_close
  AFTER UPDATE OF status ON public.table_sessions
  FOR EACH ROW WHEN (NEW.status = 'closed' AND OLD.status <> 'closed')
  EXECUTE FUNCTION public.table_sessions_on_close();

COMMIT;
