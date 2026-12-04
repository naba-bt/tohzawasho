-- 040_guest_join_times.sql
-- Who is at the table (docs/plans/next-party-and-write-offs.md, 3.7 and 4.2; PR 6): the owner's Requests screen shows
-- each table's guests by name, who holds the table, and when each was let in.
--
-- EXPAND step: three nullable columns, no backfill. The previous app version never reads or writes them.
--
--   table_session_devices.admitted_at   when the phone was let in to the table: it became the captain (started the
--                                        order, an approved resume, given the table) or a member (allowed by the
--                                        captain or the owner). Only the join time; it says nothing about the name.
--   table_session_devices.name_notice   which words were on the screen when the guest typed the name. NULL: the old
--                                        words ("your friends see it"), so the owner must never see that name.
--                                        2: "your friends and the restaurant see it". Set once, with the name, and only
--                                        when the phone says so; never by being let in later.
--   table_access_requests.name_notice   the same for a resume request's name, copied onto the phone with the name
--                                        when the owner approves it.
--
-- No backfill, on purpose: every name given before this release was given under the old words. A rollback to the
-- previous version writes names with no marker, so they stay hidden when this version returns. The trigger that clears
-- nickname when a session closes is unchanged: name_notice on its own is not personal (it is which words were shown).

BEGIN;

ALTER TABLE public.table_session_devices
  ADD COLUMN IF NOT EXISTS admitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS name_notice smallint;

ALTER TABLE public.table_access_requests
  ADD COLUMN IF NOT EXISTS name_notice smallint;

ALTER TABLE public.table_session_devices DROP CONSTRAINT IF EXISTS table_session_devices_name_notice_check;
ALTER TABLE public.table_session_devices ADD CONSTRAINT table_session_devices_name_notice_check
  CHECK (name_notice IS NULL OR name_notice BETWEEN 1 AND 32);

ALTER TABLE public.table_access_requests DROP CONSTRAINT IF EXISTS table_access_requests_name_notice_check;
ALTER TABLE public.table_access_requests ADD CONSTRAINT table_access_requests_name_notice_check
  CHECK (name_notice IS NULL OR name_notice BETWEEN 1 AND 32);

COMMIT;
