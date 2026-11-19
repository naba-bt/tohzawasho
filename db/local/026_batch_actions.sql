-- 026_batch_actions.sql
-- What the prep list needs from the database (plan 13.4, 13.5; phase 7, part 2). EXPAND step (plan 14.9):
-- three new functions and three partial indexes, nothing the previous app version reads or writes.
--
--   close_batch_now      the kitchen's "Send now": closes the open batch of one station early. It takes the
--                        same per-restaurant lock as assign_batch (024) before it touches the batch row, so
--                        it fits the one order of waiting that keeps order placement free of deadlocks.
--   finish_done_batches  marks a closed batch 'done' once none of its lines is still to be made. A batch is
--                        never reopened: the prep list decides what to show from the lines themselves, and
--                        'done' only tells the cleanup below which batches are history.
--   prune_batch_history  retention (naba-bt, PR 59 point 2): sent outbox rows after 7 days, failed ones after
--                        30, done batches after 7. A line never loses anything: its batch_id is set to null
--                        by the foreign key (ON DELETE SET NULL), exactly as 024 says. Each call removes at
--                        most p_limit rows of each kind, so one tick never holds a long delete.
--
-- BATCHING STAYS OFF. The default of batch_window_minutes is still 0 here, and nothing turns it on for a
-- restaurant: an owner chooses a window on the Settings card (the next PR), so no restaurant batches before.
--
-- Safe to run again.

BEGIN;

-- Closes the open batch of one station before its time, and announces it like a batch that ran out.
-- Returns the closed batch id, or null when the station had no open batch (the window was already closed
-- by someone else, or nothing was placed): pressing Send now twice is harmless.
CREATE OR REPLACE FUNCTION public.close_batch_now(p_business uuid, p_station text)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  closed_id uuid;
BEGIN
  -- Same lock, taken before any batch row, as assign_batch: a line being placed and a Send now cannot wait
  -- on each other's batch rows in opposite orders.
  PERFORM pg_advisory_xact_lock(hashtext('tohzawasho:batches'), hashtext(p_business::text));

  UPDATE public.batches
     SET status = 'sent', closed_at = now()
   WHERE business_id = p_business AND station = p_station AND status = 'open'
  RETURNING id INTO closed_id;

  IF closed_id IS NOT NULL THEN
    INSERT INTO public.notification_outbox (business_id, kind, station, payload, dedupe_key)
    VALUES (p_business, 'batch_ready', p_station, jsonb_build_object('batch_id', closed_id), 'batch_ready:' || closed_id)
    ON CONFLICT (dedupe_key) DO NOTHING;
  END IF;
  RETURN closed_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_done_batches()
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  finished integer;
BEGIN
  -- Only closed ('sent') batches: an open one is still collecting lines. Row locks here are on sent
  -- batches, which assign_batch and close_due_batches never wait on (they look at open ones).
  WITH done AS (
    UPDATE public.batches b
       SET status = 'done'
     WHERE b.status = 'sent'
       AND NOT EXISTS (
         SELECT 1 FROM public.order_items i
          WHERE i.batch_id = b.id AND i.status IN ('pending', 'preparing')
       )
    RETURNING 1
  )
  SELECT count(*) INTO finished FROM done;
  RETURN finished;
END;
$$;

CREATE OR REPLACE FUNCTION public.prune_batch_history(p_limit integer DEFAULT 1000)
RETURNS TABLE (outbox_rows integer, batches integer) LANGUAGE plpgsql AS $$
DECLARE
  outbox_deleted integer;
  batches_deleted integer;
BEGIN
  WITH old AS (
    SELECT id FROM public.notification_outbox
     WHERE (status = 'sent' AND sent_at < now() - interval '7 days')
        OR (status = 'failed' AND created_at < now() - interval '30 days')
     ORDER BY id
     LIMIT p_limit
       FOR UPDATE SKIP LOCKED
  ), gone AS (
    DELETE FROM public.notification_outbox o USING old WHERE o.id = old.id RETURNING 1
  )
  SELECT count(*) INTO outbox_deleted FROM gone;

  WITH old AS (
    SELECT id FROM public.batches
     WHERE status = 'done' AND closed_at < now() - interval '7 days'
     ORDER BY closed_at
     LIMIT p_limit
       FOR UPDATE SKIP LOCKED
  ), gone AS (
    DELETE FROM public.batches b USING old WHERE b.id = old.id RETURNING 1
  )
  SELECT count(*) INTO batches_deleted FROM gone;

  RETURN QUERY SELECT outbox_deleted, batches_deleted;
END;
$$;

-- The three scans above find their rows through these, so a quiet tick costs an index probe, not a table scan.
CREATE INDEX IF NOT EXISTS notification_outbox_sent_idx ON public.notification_outbox (sent_at) WHERE status = 'sent';
CREATE INDEX IF NOT EXISTS notification_outbox_failed_idx ON public.notification_outbox (created_at) WHERE status = 'failed';
CREATE INDEX IF NOT EXISTS batches_done_idx ON public.batches (closed_at) WHERE status = 'done';
-- finish_done_batches looks at closed batches that are not done yet.
CREATE INDEX IF NOT EXISTS batches_sent_idx ON public.batches (id) WHERE status = 'sent';

COMMIT;
