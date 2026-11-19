-- 025_batches_validate.sql
-- Checks the rows that existed before the foreign key from order_items.batch_id to batches (added NOT VALID
-- in 024). Its own file so it runs in its own transaction: VALIDATE CONSTRAINT only takes a lock that lets
-- readers and writers carry on, and it does not keep the stronger lock that adding the constraint needed.
-- Every existing row has a null batch_id, so this passes at once; it is here so the constraint ends up
-- fully validated and the planner may rely on it. Safe to run again.

BEGIN;
ALTER TABLE public.order_items VALIDATE CONSTRAINT order_items_batch_fk;
COMMIT;
