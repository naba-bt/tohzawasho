-- 037_push_requests.sql
-- Push for the owner's requests, and a wake-up for the outbox worker (docs/plans/staff-notifications-and-waiter-call.md,
-- PR 1: findings D1, D2, D5).
--
-- EXPAND step: one column, two functions, two triggers. The previous app version keeps working: it never reads the
-- new column (a subscription it saves leaves it null, which reads as before), its worker announces a 'request' row
-- to the screens, which ignore a kind they do not know, and nobody listens to the new signal.
--
--   push_subscriptions.role   who the device belongs to. Null on rows saved before this release: read as before
--                             (station null = the owner). Lets a waiter's device be told apart from the owner's.
--
--   request (outbox)          the owner is told when a table asks for something only the owner can answer: a
--                             first order, a large order, or a party asking to continue its tab. Decided HERE, by a
--                             trigger, so every path that asks announces it. Joins are answered by the captain and
--                             are not announced; neither is a practice table (a test session). One row per request:
--                             the dedupe_key is the request's id. The row carries ids only; the words are made when
--                             it is sent, and a request answered before then is not pushed at all.
--
--   outbox_new (signal)       every statement that writes outbox rows wakes the app's worker, so a push goes out
--                             at once instead of at the next minute's tick. One signal per statement, whatever the
--                             number of rows; it carries nothing. The tick stays as the backstop.
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.push_subscriptions ADD COLUMN IF NOT EXISTS role text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'push_subscriptions_role_check') THEN
    ALTER TABLE public.push_subscriptions
      ADD CONSTRAINT push_subscriptions_role_check CHECK (role IN ('restaurant-owner', 'waiter', 'kitchen', 'bar'));
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.table_access_requests_announce() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A practice table's requests are the owner's own test: no push.
  IF NEW.session_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.table_sessions WHERE id = NEW.session_id AND is_test
  ) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.notification_outbox (business_id, kind, station, payload, dedupe_key)
  VALUES (
    NEW.business_id, 'request', NULL,
    jsonb_build_object('request_id', NEW.id, 'request_kind', NEW.kind, 'table_id', NEW.table_id),
    'request:' || NEW.id
  )
  ON CONFLICT (dedupe_key) DO NOTHING;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS table_access_requests_announce ON public.table_access_requests;
CREATE TRIGGER table_access_requests_announce
  AFTER INSERT ON public.table_access_requests
  FOR EACH ROW WHEN (NEW.status = 'pending' AND NEW.kind IN ('first_order', 'large_order', 'resume'))
  EXECUTE FUNCTION public.table_access_requests_announce();

CREATE OR REPLACE FUNCTION public.notification_outbox_wake() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Delivered when the transaction commits, and only then; identical signals of one transaction arrive once.
  PERFORM pg_notify('outbox_new', '');
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS notification_outbox_wake ON public.notification_outbox;
CREATE TRIGGER notification_outbox_wake
  AFTER INSERT ON public.notification_outbox
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.notification_outbox_wake();

COMMIT;
