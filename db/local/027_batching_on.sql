-- 027_batching_on.sql
-- Turns batching back on (plan 13.2: 5 minutes by default), now that the prep list that shows it exists.
-- 024 shipped it switched off (default and every untouched row 0) because nothing showed batches yet. This
-- is the migration that 024's header and PR 59 promised.
--
-- Safe to run again, and safe once owners choose their own window: it acts only while the default is still
-- 0, i.e. only on the run that turns it on. A later run (or a rerun) sees default 5 and changes nothing, so
-- an owner who chose Off keeps Off. Every restaurant that is at 0 on that run is moved to 5: until this
-- release no screen could set the value, so a 0 was the switched-off default and not a choice.
--
-- Rolling back the app does not need this undone: the previous app version ignores batches.

BEGIN;

DO $$
BEGIN
  IF (SELECT column_default FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'business_settings' AND column_name = 'batch_window_minutes') = '0' THEN
    ALTER TABLE public.business_settings ALTER COLUMN batch_window_minutes SET DEFAULT 5;
    UPDATE public.business_settings SET batch_window_minutes = 5 WHERE batch_window_minutes = 0;
  END IF;
END $$;

COMMIT;
