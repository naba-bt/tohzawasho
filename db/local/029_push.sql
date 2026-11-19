-- 029_push.sql
-- Push notifications (plan 10, 14.4, 14.8). Phase 8b, part 1 (the server side).
--
-- EXPAND step (plan 14.9, D29): one new table and one new trigger. The previous app version ignores both: it
-- never reads push_subscriptions, and the outbox rows the trigger writes are only ever read by the worker of
-- this release (a row of a kind the old worker does not know is announced to screens, which ignore it).
--
--   push_subscriptions     one row per phone or browser that said yes to notifications: where to send
--                          (endpoint), the keys that encrypt the message for that device, and which station
--                          it listens to. station is null for the owner, who hears everything (plan 14.4).
--
--   new_lines (outbox)     "a new order for the kitchen". Decided HERE, by a trigger, like batches in 024, so
--                          every path that puts a line on a station (a staff order, an accepted first order,
--                          a customer round, the re-sync of an old order) announces it and none can forget.
--                          One announcement per submission and station, not one per line, so a table that
--                          orders five dishes rings one notification. dedupe_key is unique, which also means
--                          an Undo that puts a line back to pending never announces the order a second time.
--
-- The announcement carries ids only. The notification text is made when it is sent (lib/push), and never
-- holds a dish, a name or a table: a locked screen is public.
--
-- Safe to run again.

BEGIN;

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES public.business_information(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  station text CHECK (station IN ('kitchen','bar')),     -- null = owner (all events)
  created_at timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz
);
CREATE INDEX IF NOT EXISTS push_subscriptions_business_idx ON public.push_subscriptions (business_id);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON public.push_subscriptions (user_id, created_at);

CREATE OR REPLACE FUNCTION public.order_items_announce_new_lines() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.notification_outbox (business_id, kind, station, payload, dedupe_key)
  VALUES (
    NEW.business_id, 'new_lines', NEW.station,
    jsonb_build_object('submission_id', NEW.submission_id),
    'new_lines:' || NEW.submission_id || ':' || NEW.station
  )
  ON CONFLICT (dedupe_key) DO NOTHING;
  RETURN NULL;
END;
$$;

-- A line becomes pending: inserted pending, or a held line accepted. A line going back to pending after an
-- Undo has the same submission, so its dedupe_key already exists and nothing is announced twice. (Two triggers,
-- because a WHEN condition cannot read OLD on an insert.)
DROP TRIGGER IF EXISTS order_items_announce_new_lines_insert ON public.order_items;
CREATE TRIGGER order_items_announce_new_lines_insert
  AFTER INSERT ON public.order_items
  FOR EACH ROW WHEN (NEW.status = 'pending')
  EXECUTE FUNCTION public.order_items_announce_new_lines();

DROP TRIGGER IF EXISTS order_items_announce_new_lines_update ON public.order_items;
CREATE TRIGGER order_items_announce_new_lines_update
  AFTER UPDATE OF status ON public.order_items
  FOR EACH ROW WHEN (NEW.status = 'pending' AND OLD.status IS DISTINCT FROM 'pending')
  EXECUTE FUNCTION public.order_items_announce_new_lines();

COMMIT;
