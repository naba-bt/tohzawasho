-- 061_dine_in_takeaway.sql
-- Takeaway food on a table's order: a dish marked "to go", and packaging on a table's bill.
--
-- People at a table sometimes ask for a dish to take away (they eat one now and take another for later), or for what they
-- could not finish to be packed. Two small additions, both on the order that already exists, so the table keeps ONE bill:
--   * order_items.to_go: this line is to be packed for the guest to take away. The kitchen and bar see the mark; it changes
--     no price. A line is either to go or not: the same dish ordered both ways is two lines.
--   * a table's order may now carry packaging (the owner's packaging list, copied onto the order as takeaway does) and the
--     packaging figure (orders.packaging_amount), untaxed and waivable like on a takeaway.
--
-- EXPAND step, safe to run again:
--   * the new column is false for every line that exists, and for any line the previous app version writes (it never
--     reads or writes the column; its JSON copy has no to_go, and a sync only updates the rows it already has, so a stored
--     mark is never cleared by it);
--   * the order shape rule is relaxed, never tightened: every order that fits it before still fits it. The previous app
--     version never writes packaging, so it still leaves packaging_amount = 0 on a table order.

BEGIN;

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS to_go boolean NOT NULL DEFAULT false;

-- The shape rule of 058, with one change: a table order may carry packaging (an amount of 0 or more, and the waiver). It
-- still has its table and no customer fields. Added NOT VALID and validated: nothing existing is rewritten, and every order
-- that fitted the old rule fits this one.
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_kind_shape;
ALTER TABLE public.orders ADD CONSTRAINT orders_kind_shape CHECK (
  kind IN ('table', 'takeaway')
  AND (
    (kind = 'table'
      AND table_id IS NOT NULL
      AND customer_name IS NULL AND customer_phone IS NULL AND handover IS NULL AND delivery_location IS NULL
      AND packaging_amount >= 0)
    OR
    (kind = 'takeaway'
      AND table_id IS NULL
      AND customer_name IS NOT NULL AND char_length(btrim(customer_name)) BETWEEN 1 AND 80
      AND customer_phone IS NOT NULL AND char_length(btrim(customer_phone)) BETWEEN 5 AND 30
      AND handover IS NOT NULL AND handover IN ('pickup', 'delivery')
      AND ((handover = 'delivery') = (delivery_location IS NOT NULL))
      AND (delivery_location IS NULL OR char_length(btrim(delivery_location)) BETWEEN 1 AND 300)
      AND packaging_amount >= 0)
  )
) NOT VALID;
ALTER TABLE public.orders VALIDATE CONSTRAINT orders_kind_shape;

COMMIT;
