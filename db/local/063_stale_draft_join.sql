-- 063_stale_draft_join.sql
-- A phone that scans a table whose draft nobody has touched for a while can say "I'm new here" instead of "I'm with
-- <the person who started it>". That ask is shown to the owner at once (the 60 second wait for the table to answer is
-- for friends, and the table is empty), and the owner's card offers "Give the table".
--   new_here  true only for such an ask; the server sets it, and only for a draft that really has been idle
--             (STALE_DRAFT_MINUTES in lib/sessions/service.ts). Everything else stays false.
-- Expand only and re-runnable: an older app ignores the column, nothing is rewritten.
ALTER TABLE public.table_access_requests
  ADD COLUMN IF NOT EXISTS new_here boolean NOT NULL DEFAULT false;
