-- 058_takeaway_orders.sql
-- Takeaway orders (pickup or delivery): an order that has no table, a customer to call, and optional packaging.
--
-- Until now every order belonged to a table. A takeaway is the same order (the same lines, kitchen and bar screens, rates
-- and payment) with three differences, kept on the order itself so `SELECT * FROM orders`, the live stream and every
-- reader that already works on orders keep working:
--   * kind = 'takeaway', no table_id, and the customer's name and phone (and, for a delivery, where it goes);
--   * packaging: the owner keeps a list (packaging_options); a takeaway copies the chosen ones with their name and price
--     at that moment (order_packaging_lines), so a later price change never alters it. Packaging is its own figure on the
--     bill: GST and the service charge are worked out on the dishes only. The staff may waive it (packaging_waived).
--   * a payment may carry that packaging figure (payments.packaging_amount), and the net due then includes it.
--
-- EXPAND step, safe to run again:
--   * every order that exists is a 'table' order and keeps its table; nothing is rewritten;
--   * the new payments column is NULL for every old payment and for any the previous app version writes, and the snapshot
--     rule treats NULL as 0, so old rows and the previous app version stay valid;
--   * the previous app version never reads the new columns. It would not create a takeaway, and its screens only list
--     orders by table, so a takeaway is invisible to it (it could only meet one through the live stream, which tolerates
--     a missing table).

BEGIN;

-- ---------------------------------------------------------------------------------------------
-- 1. orders: the kind, the customer, the packaging figure
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'table',
  ADD COLUMN IF NOT EXISTS customer_name text,
  ADD COLUMN IF NOT EXISTS customer_phone text,
  ADD COLUMN IF NOT EXISTS handover text,
  ADD COLUMN IF NOT EXISTS delivery_location text,
  -- Staff gave the packaging free (a regular customer, a small order). The lines stay, so the choice is not lost.
  ADD COLUMN IF NOT EXISTS packaging_waived boolean NOT NULL DEFAULT false,
  -- What packaging is charged on this order: the lines' total, or 0 when waived. A derived copy like subtotal and total.
  ADD COLUMN IF NOT EXISTS packaging_amount numeric(12,2) NOT NULL DEFAULT 0;

ALTER TABLE public.orders ALTER COLUMN table_id DROP NOT NULL;

-- A table order has its table and no customer fields; a takeaway has no table, a name, a phone and a way of handing over,
-- and a delivery has a location while a pickup does not. Added NOT VALID and validated: nothing existing is rewritten, and
-- every existing order is a table order that fits.
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_kind_shape;
ALTER TABLE public.orders ADD CONSTRAINT orders_kind_shape CHECK (
  kind IN ('table', 'takeaway')
  AND (
    (kind = 'table'
      AND table_id IS NOT NULL
      AND customer_name IS NULL AND customer_phone IS NULL AND handover IS NULL AND delivery_location IS NULL
      AND packaging_amount = 0 AND packaging_waived = false)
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

-- The takeaways a restaurant still has open: a small partial index, however many table orders there are.
CREATE INDEX IF NOT EXISTS orders_takeaway_open_idx
  ON public.orders (business_id, created_at) WHERE kind = 'takeaway' AND payment_status = 'pending';

-- ---------------------------------------------------------------------------------------------
-- 2. The owner's packaging list
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.packaging_options (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES public.business_information(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  price         numeric(10,2) NOT NULL CHECK (price >= 0),
  display_order integer NOT NULL DEFAULT 0,
  -- Removing an option archives it: takeaways that used it keep their copy, and it no longer shows in the list.
  archived_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS packaging_options_name_idx
  ON public.packaging_options (business_id, lower(btrim(name))) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS packaging_options_business_idx
  ON public.packaging_options (business_id, display_order) WHERE archived_at IS NULL;

-- ---------------------------------------------------------------------------------------------
-- 3. The packaging on one takeaway: a copy of the option as it was when chosen
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_packaging_lines (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id          uuid NOT NULL,
  order_id             uuid NOT NULL,
  -- The list entry it came from, kept only for the owner's reference: the name and price below are what count.
  packaging_option_id  uuid REFERENCES public.packaging_options(id) ON DELETE SET NULL,
  name                 text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  unit_price           numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity             integer NOT NULL CHECK (quantity > 0 AND quantity <= 99),
  CONSTRAINT order_packaging_lines_order_fkey FOREIGN KEY (order_id, business_id)
    REFERENCES public.orders (id, business_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS order_packaging_lines_order_idx ON public.order_packaging_lines (order_id);
CREATE UNIQUE INDEX IF NOT EXISTS order_packaging_lines_option_idx
  ON public.order_packaging_lines (order_id, packaging_option_id) WHERE packaging_option_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 4. payments: the packaging figure, and the snapshot rule that includes it
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS packaging_amount numeric(12,2) CHECK (packaging_amount IS NULL OR packaging_amount >= 0);

-- The net due is what the payment is made of: the dishes after any discount, GST and the service charge on them, and the
-- packaging (NULL counts as 0, so every payment before this release and any the previous app version writes still holds).
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_snapshot_check;
ALTER TABLE public.payments ADD CONSTRAINT payments_snapshot_check CHECK (
  num_nonnulls(calc_policy_version, subtotal_before_discount, discount_amount, gst_base, service_charge_base,
               gst_amount, service_charge_amount, net_due) IN (0, 8)
  AND (calc_policy_version IS NULL OR (
        calc_policy_version > 0
        AND subtotal_before_discount >= 0 AND discount_amount >= 0 AND discount_amount <= subtotal_before_discount
        AND gst_base >= 0 AND service_charge_base >= 0 AND gst_amount >= 0 AND service_charge_amount >= 0
        AND net_due = subtotal_before_discount - discount_amount + gst_amount + service_charge_amount + coalesce(packaging_amount, 0)
        AND net_due = total_amount))
) NOT VALID;
ALTER TABLE public.payments VALIDATE CONSTRAINT payments_snapshot_check;

COMMIT;
