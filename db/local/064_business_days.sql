-- 064_business_days.sql
-- The business day, closed by hand (docs/plans/business-day-close.md, section 5.1). EXPAND step: one new column with a default
-- and two new tables. No existing table, column or constraint changes, so the previous app version runs unchanged against
-- this schema and never reads these. Nothing calls them until the DAY_CLOSE_ENABLED switch is turned on.
--
--   business_settings.day_tracking_from   Where the first open day starts, before any day has been closed. Existing
--                                         restaurants start at midnight today (Bhutan time) so nothing already paid is cut.
--   business_days                         One row per closed day, written once, with the figures frozen as they were read out.
--                                         Changed only by reopening the latest day (the reopen path sets a transaction flag).
--   business_day_reopens                  One row per reopen: what had been closed, who closed it, who reopened it and when.
--                                         Append-only, so a reopen stays visible after the day's own row is gone.
--
-- Names are kept next to the ids (closed_by_label, reopened_by_label), as audit_log keeps actor_label: a staff account can be
-- removed, and "closed by Tashi" must still read afterwards. Safe to run again.

BEGIN;

-- Restaurants that exist now start at midnight today, Bhutan time, so nothing already paid is cut. Only when the column is
-- added here: running the file again must not move a start that has been in use (or one a close has already passed).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'business_settings' AND column_name = 'day_tracking_from'
  ) THEN
    ALTER TABLE public.business_settings ADD COLUMN day_tracking_from timestamptz NOT NULL DEFAULT now();
    UPDATE public.business_settings
       SET day_tracking_from = date_trunc('day', now() AT TIME ZONE 'Asia/Thimphu') AT TIME ZONE 'Asia/Thimphu';
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.business_days (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES public.business_information(id),
  opened_at       timestamptz NOT NULL,
  closed_at       timestamptz NOT NULL,
  closed_by       uuid NOT NULL,
  closed_by_label text NOT NULL,
  label           date NOT NULL,
  revenue         numeric NOT NULL CHECK (revenue >= 0),
  cash            numeric NOT NULL CHECK (cash >= 0),
  bank            numeric NOT NULL CHECK (bank >= 0),
  gst             numeric NOT NULL,
  service         numeric NOT NULL,
  orders          integer NOT NULL CHECK (orders > 0),
  counted_cash    numeric CHECK (counted_cash IS NULL OR counted_cash >= 0),
  note            text CHECK (note IS NULL OR char_length(note) <= 500),
  CHECK (closed_at > opened_at),
  CHECK (cash + bank = revenue)
);
CREATE UNIQUE INDEX IF NOT EXISTS business_days_closed_idx ON public.business_days (business_id, closed_at);

CREATE TABLE IF NOT EXISTS public.business_day_reopens (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES public.business_information(id),
  label             date NOT NULL,
  opened_at         timestamptz NOT NULL,
  closed_at         timestamptz NOT NULL,
  closed_by         uuid NOT NULL,
  closed_by_label   text NOT NULL,
  revenue           numeric NOT NULL,
  cash              numeric NOT NULL,
  bank              numeric NOT NULL,
  counted_cash      numeric,
  reopened_at       timestamptz NOT NULL DEFAULT now(),
  reopened_by       uuid NOT NULL,
  reopened_by_label text NOT NULL
);
CREATE INDEX IF NOT EXISTS business_day_reopens_idx ON public.business_day_reopens (business_id, reopened_at DESC);

-- A closed day is never edited, and is deleted only by the reopen path, which sets app.day_reopen for its own transaction
-- (the same idea as audit_log and app.audit_prune, 057). This stops mistakes, not someone with full database access. No TRUNCATE
-- guard on purpose: both tables reference business_information, and the other database tests clear it with TRUNCATE ... CASCADE.
CREATE OR REPLACE FUNCTION public.business_days_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.day_reopen', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'A closed day is changed only by reopening the latest one' USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS business_days_guard_rows ON public.business_days;
CREATE TRIGGER business_days_guard_rows
  BEFORE UPDATE OR DELETE ON public.business_days
  FOR EACH ROW EXECUTE FUNCTION public.business_days_guard();

CREATE OR REPLACE FUNCTION public.business_day_reopens_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'business_day_reopens is append-only' USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS business_day_reopens_append_only_rows ON public.business_day_reopens;
CREATE TRIGGER business_day_reopens_append_only_rows
  BEFORE UPDATE OR DELETE ON public.business_day_reopens
  FOR EACH ROW EXECUTE FUNCTION public.business_day_reopens_append_only();

COMMIT;
