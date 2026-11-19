-- 024_batches_outbox.sql
-- Batches and the notification outbox (plan 13, 14.3, 14.8). Phase 7, part 1.
--
-- EXPAND step (plan 14.9, D29): two new tables, one column constraint and three functions. The previous
-- app version never sets order_items.batch_id and ignores both tables, so it keeps working on this schema.
--
-- A BATCH is a rolling window per restaurant and station (plan 13.2): it opens when the first line for the
-- station is placed and closes batch_window_minutes later (0 = off, no batches). It is a view and a
-- notification, never a delay: a line is visible to its station the moment it is placed, the batch only
-- groups it. Which batch a line belongs to is decided HERE, in the database, by a trigger on order_items,
-- so every path that places a line (a staff order, an accepted first order, a customer round, the
-- legacy-JSON re-sync) is batched the same way and none of them can forget.
--
-- Who closes a batch is also decided in SQL: close_due_batches() is one UPDATE ... WHERE status = 'open'
-- AND closes_at <= now() RETURNING, so two callers (two server instances, a tick and a new line) can never
-- both close the same batch, and the outbox row that announces the close is written by the same statement.
-- A line placed after the close time opens the next batch even when no tick has run yet.
--
-- The OUTBOX (plan 14.8) is what makes a notification survive a crash: the row is written in the same
-- transaction as the event, and a worker claims due rows with a lease (one short statement), sends
-- outside any transaction and marks them sent. Delivery is at least once; screens hide duplicates by
-- dedupe_key, which is also unique here so the same event can never be queued twice.
--
-- BATCHING SHIPS SWITCHED OFF, AND STAYS OFF UNTIL AN OWNER CHOOSES. batch_window_minutes defaulted to 5
-- (015), so every restaurant would have started batching the moment this deployed, with nothing to show for
-- it. This migration moves the default and every untouched row (no screen has ever set the value, so a 5 is
-- the old default and not a choice) to 0 = off. No later migration turns it back on: live restaurants keep
-- today's behaviour (plan 16, step 4) and an owner picks 5, 10 or 15 minutes on the Settings card.
--
-- Safe to run again: the switch-off below happens only on the run that creates the batches table. A rerun
-- after owners chose their own window leaves every choice alone.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.batches') IS NULL THEN
    ALTER TABLE public.business_settings ALTER COLUMN batch_window_minutes SET DEFAULT 0;
    UPDATE public.business_settings SET batch_window_minutes = 0 WHERE batch_window_minutes = 5;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id) ON DELETE CASCADE,
  station text NOT NULL CHECK (station IN ('kitchen','bar')),
  -- open: still collecting lines; sent: closed and announced to the station; done: every line is ready or served
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','sent','done')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  closes_at timestamptz NOT NULL,
  closed_at timestamptz
);
-- At most one open batch per restaurant and station: the rolling window.
CREATE UNIQUE INDEX IF NOT EXISTS batches_one_open_per_station
  ON public.batches (business_id, station) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS batches_business_station_closed_idx
  ON public.batches (business_id, station, closed_at DESC);

-- order_items.batch_id has existed since 013 without a table to point at. Deleting a batch never deletes a
-- line (billed history), it only forgets which window it was in. Added NOT VALID: new rows are checked at
-- once, and the check of the existing rows (which would otherwise hold a lock on every line while it reads
-- them all) is done by 025_batches_validate.sql in its own transaction.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'order_items_batch_fk') THEN
    ALTER TABLE public.order_items
      ADD CONSTRAINT order_items_batch_fk FOREIGN KEY (batch_id) REFERENCES public.batches(id) ON DELETE SET NULL NOT VALID;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS order_items_batch_idx ON public.order_items (batch_id) WHERE batch_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.notification_outbox (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES public.business_information(id) ON DELETE CASCADE,
  kind text NOT NULL,                              -- batch_ready now; new_lines, request, bill, ready_to_serve later
  station text CHECK (station IN ('kitchen','bar')),
  payload jsonb NOT NULL,                          -- ids only, never a name or a coordinate
  dedupe_key text NOT NULL UNIQUE,                 -- also the event id the screen uses to hide duplicates
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS notification_outbox_due_idx
  ON public.notification_outbox (next_attempt_at, id) WHERE status = 'pending';

-- Closes the batches of a restaurant (or of every restaurant, when p_business is null) whose time is up, and
-- queues one announcement for each. Returns how many it closed. Whether anything is left to prepare is
-- decided when the announcement is delivered, not here: a line committed while this statement waits for a
-- lock would not be visible to a check made here, and a delivery-time check always reads the latest lines.
-- p_station narrows it to one station (the new-line path only needs its own).
CREATE OR REPLACE FUNCTION public.close_due_batches(p_business uuid DEFAULT NULL, p_station text DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  closed_count integer;
BEGIN
  -- The rows are locked in a fixed order (restaurant, then kitchen before bar) so that two callers closing
  -- both stations can never each hold one and wait for the other.
  WITH due AS (
    SELECT b.id FROM public.batches b
     WHERE b.status = 'open' AND b.closes_at <= now()
       AND (p_business IS NULL OR b.business_id = p_business)
       AND (p_station IS NULL OR b.station = p_station)
     ORDER BY b.business_id, (b.station <> 'kitchen'), b.id
       FOR UPDATE
  ), closed AS (
    UPDATE public.batches b
       SET status = 'sent', closed_at = now()
      FROM due
     WHERE b.id = due.id AND b.status = 'open' AND b.closes_at <= now()
    RETURNING b.id, b.business_id, b.station
  ), queued AS (
    INSERT INTO public.notification_outbox (business_id, kind, station, payload, dedupe_key)
    SELECT c.business_id, 'batch_ready', c.station, jsonb_build_object('batch_id', c.id), 'batch_ready:' || c.id
      FROM closed c
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO closed_count FROM closed;
  RETURN closed_count;
END;
$$;

-- The open batch a line placed now belongs to, opening one when there is none. Null when the restaurant
-- has batching off (batch_window_minutes = 0).
--
-- Most lines find their batch already open and running, and join it without taking any lock. Only a line
-- that has to close a window or open a new one takes the restaurant's batch lock, held until its
-- transaction ends. That serialises the rare work per restaurant, so two orders that each place a kitchen
-- and a bar line can never meet halfway (each holding one batch, one waiting on a batch the other is
-- creating or closing), which Postgres would settle by aborting one order's placement. The lock is
-- taken before any batch row is touched, and the rows are always taken kitchen first (close_due_batches),
-- so there is one order of waiting and no cycle.
CREATE OR REPLACE FUNCTION public.assign_batch(p_business uuid, p_station text)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  window_minutes integer;
  batch uuid;
BEGIN
  SELECT batch_window_minutes INTO window_minutes FROM public.business_settings WHERE business_id = p_business;
  IF coalesce(window_minutes, 0) <= 0 THEN RETURN NULL; END IF;

  SELECT id INTO batch FROM public.batches
   WHERE business_id = p_business AND station = p_station AND status = 'open' AND closes_at > now();
  IF batch IS NOT NULL THEN RETURN batch; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('tohzawasho:batches'), hashtext(p_business::text));
  -- A window that ran out is closed first (and announced) so this line opens the next one, even when no
  -- tick has come yet. Both stations' due windows are closed together, in one fixed order.
  PERFORM public.close_due_batches(p_business);

  -- Looked at again: another order may have opened the batch while this one waited for the lock.
  SELECT id INTO batch FROM public.batches WHERE business_id = p_business AND station = p_station AND status = 'open';
  IF batch IS NULL THEN
    INSERT INTO public.batches (business_id, station, closes_at)
    VALUES (p_business, p_station, now() + make_interval(mins => window_minutes))
    RETURNING id INTO batch;
  END IF;
  RETURN batch;
END;
$$;

-- Every line that becomes pending (inserted pending, or a held line accepted) joins the open batch of its
-- station. A line that already has a batch keeps it: an undo moves a line back to pending and it stays in
-- the window it was first announced in.
CREATE OR REPLACE FUNCTION public.order_items_set_batch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'pending' AND NEW.batch_id IS NULL THEN
    NEW.batch_id := public.assign_batch(NEW.business_id, NEW.station);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS order_items_set_batch ON public.order_items;
CREATE TRIGGER order_items_set_batch
  BEFORE INSERT OR UPDATE OF status ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.order_items_set_batch();

COMMIT;
