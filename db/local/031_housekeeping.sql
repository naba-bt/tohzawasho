-- 031_housekeeping.sql
-- Daily housekeeping for the tick (plan 14.8). EXPAND step (plan 14.9, D29): one new table and one new function;
-- the previous app version ignores both.
--
-- The tick runs once a minute, but some jobs (clearing expired sign-in data) only need to run once a day. "Is it
-- due?" is decided here, in one statement, like every other decision the tick triggers: claim_housekeeping()
-- records the run and answers true for exactly one caller, once per interval, however many ticks or server
-- instances ask at the same moment, and across restarts (the time is stored, not remembered in memory).
-- A job that fails gives its claim back (the app sets last_run to the epoch), so the next tick tries again.
--
-- Safe to run again.

BEGIN;

CREATE TABLE IF NOT EXISTS public.housekeeping_runs (
  job text PRIMARY KEY,
  last_run timestamptz NOT NULL
);

-- True when the job is due (never run, or last run at least p_every ago), and records the run in the same
-- statement; false otherwise. Two callers at once cannot both get true: the second waits for the first row lock
-- and then sees the new time.
CREATE OR REPLACE FUNCTION public.claim_housekeeping(p_job text, p_every interval)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  claimed integer;
BEGIN
  INSERT INTO public.housekeeping_runs (job, last_run) VALUES (p_job, now())
  ON CONFLICT (job) DO UPDATE SET last_run = now() WHERE public.housekeeping_runs.last_run <= now() - p_every;
  GET DIAGNOSTICS claimed = ROW_COUNT;
  RETURN claimed > 0;
END;
$$;

COMMIT;
