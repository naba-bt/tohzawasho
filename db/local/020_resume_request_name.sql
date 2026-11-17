-- 020_resume_request_name.sql
-- The name a phone gives when it asks to resume a table after the idle lock (plan 7.4). Phase 5a, part 5.
--
-- EXPAND step (plan 14.9, D29): one nullable column, a check and a trigger. The previous app version never
-- reads or writes it.
--
-- A name normally lives in one place, table_session_devices.nickname, and is cleared when the session closes.
-- A resume is asked for AFTER the old session closed, so the name has to wait somewhere until the owner
-- answers. It waits on the request, only for kind 'resume', and the database clears it the moment the
-- request is no longer pending, whatever the reason (approved: it moved to the device first; declined,
-- expired or cancelled: it is simply gone). No code path has to remember to do it.
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.table_access_requests ADD COLUMN IF NOT EXISTS nickname text;

ALTER TABLE public.table_access_requests DROP CONSTRAINT IF EXISTS table_access_requests_nickname_check;
ALTER TABLE public.table_access_requests ADD CONSTRAINT table_access_requests_nickname_check
  CHECK (nickname IS NULL OR (kind = 'resume' AND char_length(nickname) BETWEEN 1 AND 20));

CREATE OR REPLACE FUNCTION public.table_access_requests_clear_name()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  NEW.nickname := NULL;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS table_access_requests_clear_name ON public.table_access_requests;
CREATE TRIGGER table_access_requests_clear_name
  BEFORE UPDATE OF status ON public.table_access_requests
  FOR EACH ROW WHEN (NEW.status <> 'pending' AND NEW.nickname IS NOT NULL)
  EXECUTE FUNCTION public.table_access_requests_clear_name();

COMMIT;
