-- 043_billing_schema.sql
-- Billing 1/5 (issue #155, part of #151): the database structures for the new checkout, combined billing and
-- discounts. NO BEHAVIOUR CHANGE: nothing reads or writes any of this yet. #156 teaches the readers, #157 writes the
-- first new-format payments.
--
-- EXPAND step, additive only. Every new column is nullable, every new table is empty, and nothing existing is
-- replaced, so the previous app version keeps working on this schema (it inserts payments with the columns it knows,
-- and the new ones stay NULL). A rollback of the app does not undo this migration, and does not need to.
--
-- What is added:
--   1. payment_groups     one record per COMBINED payment: business, who took it, the master copy of the payer, the
--                         totals and a receipt snapshot. A combined payment still has ONE payments row per original
--                         order (payments_order_id_unique stays).
--   2. payments.payment_group_id  (nullable) which group a payment row belongs to.
--   3. checkout_requests  the ONLY place a checkout request id lives, for single-table and combined checkout. A row is
--                         written once, final: 'completed' (it links to its payment or group) or 'cancelled' (it links to
--                         neither). There is no 'pending' state, and a row is never changed or deleted.
--   4. a versioned payment snapshot on payments (nullable, so every old row stays valid): see "Snapshot" below.
--   5. composite foreign keys that carry the business id, so the database itself refuses a link across two
--      restaurants. They sit ALONGSIDE the existing single-column keys.
--
-- Meaning of the amounts (unchanged): orders.total is the bill BEFORE any discount. payments.total_amount is the net
-- amount RECEIVED for that order. A snapshot's net_due must equal it.
--
-- Why the existing keys stay, and no link from orders back to payments: the database adapter (lib/db/pgrest.ts) finds an
-- embedded join such as payments!inner(created_at) through SINGLE-column foreign keys only. Replacing
-- payments.order_id -> orders.id, or adding a second single-column path between orders and payments, would break or
-- make ambiguous every read that embeds one in the other. The adapter ignores composite keys, so the new links below
-- (all composite) are invisible to it.
--
-- Snapshot: COLUMNS, not one JSON value. The reports of #156 add GST and service-charge amounts and discounts across a
-- period, and the checks below (amounts are never negative, a discount never passes the subtotal, net due is the
-- discounted subtotal plus both charges and equals the money received, all-or-nothing, a discount always comes with its
-- type, value, reason and owner) are what stop a bug in a later release from saving a wrong figure into a permanent
-- payment record. JSON could not be checked like that. calc_policy_version says which rules produced the figures, so
-- a later change of the rules adds a version instead of reinterpreting old rows. Original item prices and the rate
-- snapshots stay on the order as they are.
--
-- Existing data: payments.business_id and its order's business_id are expected to agree, but nothing enforced it
-- before. If a mismatching row exists, the composite key payments(order_id, business_id) -> orders(id, business_id) is
-- added NOT VALID (it still protects every new or changed row), a WARNING says how many rows disagree, and the key is
-- validated by a later run once they are fixed. The migration never fails over old data and never rewrites it.
--
-- Safe to run again: every object is created only if missing.

BEGIN;

-- ---------------------------------------------------------------------------------------------
-- Composite targets: a unique (id, business_id) so other tables can point at "this payment of this business".
-- ---------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_id_business_uk' AND conrelid = 'public.payments'::regclass
  ) THEN
    ALTER TABLE public.payments ADD CONSTRAINT payments_id_business_uk UNIQUE (id, business_id);
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. payment_groups
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  created_by uuid NOT NULL REFERENCES public.users(id),            -- the owner who took the payment
  -- The master copy of the payer. A combined bill has one payer; each payment row gets its own copy so receipts,
  -- search and the bank filter keep working on rows.
  phone_number text,
  journal_number text,
  bank_name text,
  participants_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  order_count integer NOT NULL,
  -- Totals, the sum of the group's payment rows. Never add them to those rows when counting revenue.
  subtotal_before_discount numeric(12,2) NOT NULL,
  discount_total numeric(12,2) NOT NULL DEFAULT 0,
  gst_total numeric(12,2) NOT NULL,
  service_charge_total numeric(12,2) NOT NULL,
  total_amount numeric(12,2) NOT NULL,                              -- the net amount received
  calc_policy_version smallint NOT NULL,
  receipt_snapshot jsonb NOT NULL,                                  -- every table's lines, charges and discount as paid
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_groups_id_business_uk UNIQUE (id, business_id),
  CONSTRAINT payment_groups_bank_name_check CHECK (bank_name IS NULL OR bank_name = ANY (ARRAY['Cash','BDBL ePay','BNB MyPay','BNB mPay','DK Bank','DrukPay','eTeeru','goBOB','mBOB','tPay'])),
  CONSTRAINT payment_groups_order_count_check CHECK (order_count >= 2),
  CONSTRAINT payment_groups_amounts_check CHECK (
    subtotal_before_discount >= 0 AND discount_total >= 0 AND gst_total >= 0 AND service_charge_total >= 0
    AND discount_total <= subtotal_before_discount
    AND total_amount > 0
    AND total_amount = subtotal_before_discount - discount_total + gst_total + service_charge_total),
  CONSTRAINT payment_groups_policy_check CHECK (calc_policy_version > 0),
  CONSTRAINT payment_groups_receipt_check CHECK (jsonb_typeof(receipt_snapshot) = 'object')
);
CREATE INDEX IF NOT EXISTS payment_groups_business_created_idx ON public.payment_groups (business_id, created_at DESC);

-- ---------------------------------------------------------------------------------------------
-- 2 and 4. payments: the group link and the snapshot (all nullable)
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS payment_group_id uuid,
  -- Snapshot: how this payment's amount was worked out. All of the first eight are set together, or none.
  ADD COLUMN IF NOT EXISTS calc_policy_version smallint,
  ADD COLUMN IF NOT EXISTS subtotal_before_discount numeric(12,2),
  ADD COLUMN IF NOT EXISTS discount_amount numeric(12,2),            -- this order's share (0 when there is no discount)
  ADD COLUMN IF NOT EXISTS gst_base numeric(12,2),                   -- what GST was calculated on
  ADD COLUMN IF NOT EXISTS service_charge_base numeric(12,2),        -- what the service charge was calculated on
  ADD COLUMN IF NOT EXISTS gst_amount numeric(12,2),
  ADD COLUMN IF NOT EXISTS service_charge_amount numeric(12,2),
  ADD COLUMN IF NOT EXISTS net_due numeric(12,2),                    -- must equal total_amount: the money received
  -- The discount that was applied, set together or none: its kind, what the owner typed, why, and who.
  ADD COLUMN IF NOT EXISTS discount_type text,
  ADD COLUMN IF NOT EXISTS discount_entered_value numeric(12,2),     -- Nu. for 'fixed', a percentage for 'percent'
  ADD COLUMN IF NOT EXISTS discount_reason text,
  ADD COLUMN IF NOT EXISTS discount_by uuid REFERENCES public.users(id);

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_snapshot_check;
ALTER TABLE public.payments ADD CONSTRAINT payments_snapshot_check CHECK (
  -- all or nothing
  num_nonnulls(calc_policy_version, subtotal_before_discount, discount_amount, gst_base, service_charge_base,
               gst_amount, service_charge_amount, net_due) IN (0, 8)
  -- sane figures, and the net due is exactly what it is made of and what was received
  AND (calc_policy_version IS NULL OR (
        calc_policy_version > 0
        AND subtotal_before_discount >= 0 AND discount_amount >= 0 AND discount_amount <= subtotal_before_discount
        AND gst_base >= 0 AND service_charge_base >= 0 AND gst_amount >= 0 AND service_charge_amount >= 0
        AND net_due = subtotal_before_discount - discount_amount + gst_amount + service_charge_amount
        AND net_due = total_amount))
);

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_discount_check;
ALTER TABLE public.payments ADD CONSTRAINT payments_discount_check CHECK (
  num_nonnulls(discount_type, discount_entered_value, discount_reason, discount_by) IN (0, 4)
  -- a discount has a snapshot, and any amount taken off has its reason on record
  AND (num_nonnulls(discount_type, discount_entered_value, discount_reason, discount_by) = 0 OR calc_policy_version IS NOT NULL)
  AND (coalesce(discount_amount, 0) = 0 OR discount_type IS NOT NULL)
  AND (discount_type IS NULL OR discount_type IN ('fixed', 'percent'))
  AND (discount_entered_value IS NULL OR discount_entered_value > 0)
  AND (discount_type IS DISTINCT FROM 'percent' OR discount_entered_value <= 100)
  AND (discount_reason IS NULL OR char_length(discount_reason) BETWEEN 3 AND 200)
);

CREATE INDEX IF NOT EXISTS payments_group_idx ON public.payments (payment_group_id) WHERE payment_group_id IS NOT NULL;

-- A payment row belongs to a group of its own business (a NULL group is not checked).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_group_business_fk' AND conrelid = 'public.payments'::regclass
  ) THEN
    ALTER TABLE public.payments ADD CONSTRAINT payments_group_business_fk
      FOREIGN KEY (payment_group_id, business_id) REFERENCES public.payment_groups (id, business_id);
  END IF;
END
$$;

-- A payment is for an order of its own business. Alongside the existing single-column key, which stays. Added NOT VALID
-- first, so it protects new rows at once, and validated only when the existing rows agree (see the header).
DO $$
DECLARE
  mismatched bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_order_business_fk' AND conrelid = 'public.payments'::regclass
  ) THEN
    ALTER TABLE public.payments ADD CONSTRAINT payments_order_business_fk
      FOREIGN KEY (order_id, business_id) REFERENCES public.orders (id, business_id) NOT VALID;
  END IF;

  IF NOT (SELECT convalidated FROM pg_constraint WHERE conname = 'payments_order_business_fk' AND conrelid = 'public.payments'::regclass) THEN
    SELECT count(*) INTO mismatched
      FROM public.payments p
      JOIN public.orders o ON o.id = p.order_id
     WHERE o.business_id <> p.business_id;
    IF mismatched = 0 THEN
      ALTER TABLE public.payments VALIDATE CONSTRAINT payments_order_business_fk;
    ELSE
      RAISE WARNING 'payments_order_business_fk left NOT VALID: % payment(s) have a business id different from their order''s. New rows are checked; fix those rows and run ALTER TABLE public.payments VALIDATE CONSTRAINT payments_order_business_fk.', mismatched;
    END IF;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. checkout_requests
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.checkout_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  request_id text NOT NULL,                                         -- made by the browser, one per checkout attempt
  state text NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES public.users(id),          -- the owner who confirmed it, or who abandoned it
  checkout_type text,
  request_fingerprint text,                                         -- what the request was: checkout type, orders, quote, payer
  payment_id uuid,
  payment_group_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),                    -- when the outcome was recorded (rows are written final)
  CONSTRAINT checkout_requests_request_id_check CHECK (char_length(request_id) BETWEEN 8 AND 64),
  CONSTRAINT checkout_requests_state_check CHECK (state IN ('completed', 'cancelled')),
  CONSTRAINT checkout_requests_type_check CHECK (checkout_type IS NULL OR checkout_type IN ('single', 'combined')),
  CONSTRAINT checkout_requests_fingerprint_check CHECK (request_fingerprint IS NULL OR char_length(request_fingerprint) > 0),
  -- 'completed' says what it was and links to exactly one payment (single) or group (combined).
  -- 'cancelled' links to neither, and may have no type or fingerprint: the server may never have received the request.
  CONSTRAINT checkout_requests_outcome_check CHECK (
    (state = 'completed' AND checkout_type IS NOT NULL AND request_fingerprint IS NOT NULL AND (
        (checkout_type = 'single' AND payment_id IS NOT NULL AND payment_group_id IS NULL)
     OR (checkout_type = 'combined' AND payment_group_id IS NOT NULL AND payment_id IS NULL)))
    OR (state = 'cancelled' AND payment_id IS NULL AND payment_group_id IS NULL)),
  CONSTRAINT checkout_requests_payment_fk FOREIGN KEY (payment_id, business_id)
    REFERENCES public.payments (id, business_id),
  CONSTRAINT checkout_requests_group_fk FOREIGN KEY (payment_group_id, business_id)
    REFERENCES public.payment_groups (id, business_id)
);
-- One answer per request id within a restaurant.
CREATE UNIQUE INDEX IF NOT EXISTS checkout_requests_request_uk ON public.checkout_requests (business_id, request_id);
-- A payment or a group is the result of at most one request.
CREATE UNIQUE INDEX IF NOT EXISTS checkout_requests_payment_uk ON public.checkout_requests (payment_id) WHERE payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS checkout_requests_group_uk ON public.checkout_requests (payment_group_id) WHERE payment_group_id IS NOT NULL;

-- A request row is final: it is never changed or deleted (a cancelled one must not become a payment, a completed one
-- must not vanish and let the same id pay again). Payments and groups it points at cannot be deleted either (no
-- ON DELETE action on the keys above).
CREATE OR REPLACE FUNCTION public.checkout_requests_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A checkout request is final: it cannot be changed or deleted';
END;
$$;

DROP TRIGGER IF EXISTS checkout_requests_final ON public.checkout_requests;
CREATE TRIGGER checkout_requests_final
  BEFORE UPDATE OR DELETE ON public.checkout_requests
  FOR EACH ROW EXECUTE FUNCTION public.checkout_requests_final();

COMMIT;
