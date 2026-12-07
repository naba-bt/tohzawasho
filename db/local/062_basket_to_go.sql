-- 062_basket_to_go.sql
-- A guest can mark a dish "to go" when putting it on the table's shared list. The mark travels with the list row until
-- the list is sent, then becomes order_items.to_go (migration 061) on the order.
--
-- EXPAND step, safe to run again: the column is false for every row that exists and for any row the previous app version
-- writes (it never reads or writes the column). A list row marked to go is never merged with the same dish eaten here: they
-- are two rows, as two portions already are.

BEGIN;

ALTER TABLE public.basket_items
  ADD COLUMN IF NOT EXISTS to_go boolean NOT NULL DEFAULT false;

COMMIT;
