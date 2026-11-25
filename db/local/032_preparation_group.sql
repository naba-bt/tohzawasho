-- 032_preparation_group.sql
-- Which Start press moved a line to Preparing (audit F10, issue #104). EXPAND step (plan 14.9, D29): one new nullable
-- column; the previous app version never reads or writes it, so a deploy in either direction is safe.
--
-- The station screen used to guess "these dishes were started together" from start times within 5 seconds of
-- each other, which chained separate presses (0, 4 and 8 s) into one group and split one slow press into two. Now
-- each Start press makes up one id and stamps it on exactly the lines it moved; the Preparing column groups by it.
-- Lines already Preparing when this runs, and lines the previous app version starts, have no id and are grouped
-- the old way until they clear.
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS preparation_group_id uuid;

COMMENT ON COLUMN public.order_items.preparation_group_id IS
  'One id per Start press, shared by every line that press moved to Preparing (null for lines started before this column existed, and while a line is not being prepared after an Undo).';

COMMIT;
