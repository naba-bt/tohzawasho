-- 013_order_items.sql
-- Order lines move out of the JSON array orders.items into their own table (plan 14.2, decision D7).
--
-- This is an EXPAND step (plan 14.9, D29): it adds tables and functions only. orders.items stays, and
-- the app keeps writing it, derived from the rows inside the same transaction as every change, so
-- every existing reader (receipts, payments, analytics, the order screens) and the previous app
-- version keep working. The rows are what the app changes and locks; the JSON is a copy kept in step.
--
-- Safe to run again: every object is created only if missing and the backfill skips orders that
-- already have rows.

BEGIN;

-- A composite key so a line or submission can point at "this order of this business" and nothing else.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_id_business_uk' AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_id_business_uk UNIQUE (id, business_id);
  END IF;
END
$$;

-- One "place order" press (or one edit that adds lines). Staff only for now; the customer columns are
-- here so the later phases do not need another change to this table.
CREATE TABLE IF NOT EXISTS public.order_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  order_id uuid,
  session_id uuid,                                       -- customer sessions arrive in a later phase
  actor_device_id uuid,                                  -- a customer's device ...
  actor_user_id uuid REFERENCES public.users(id),        -- ... or a staff user
  source text NOT NULL CHECK (source IN ('staff','customer')),
  status text NOT NULL CHECK (status IN ('held','accepted','rejected','cancelled')),
  client_request_id text NOT NULL CHECK (length(client_request_id) BETWEEN 8 AND 64),
  payload_hash text NOT NULL,                            -- the same key with different content is refused
  is_test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by uuid REFERENCES public.users(id),
  CONSTRAINT order_submissions_order_fk FOREIGN KEY (order_id, business_id)
    REFERENCES public.orders (id, business_id) ON DELETE CASCADE,
  CONSTRAINT order_submissions_exactly_one_actor CHECK ((actor_device_id IS NOT NULL) <> (actor_user_id IS NOT NULL)),
  CONSTRAINT order_submissions_id_business_uk UNIQUE (id, business_id)
);
-- Separate request-id namespaces: one per customer device, one per staff user within a restaurant.
CREATE UNIQUE INDEX IF NOT EXISTS order_submissions_customer_request
  ON public.order_submissions (actor_device_id, client_request_id) WHERE actor_device_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS order_submissions_staff_request
  ON public.order_submissions (business_id, actor_user_id, client_request_id) WHERE actor_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS order_submissions_order_idx ON public.order_submissions (order_id);

CREATE TABLE IF NOT EXISTS public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),         -- a fresh UUID for every line, imported ones included
  seq bigint GENERATED ALWAYS AS IDENTITY,               -- insertion order, so lines keep the order they were added in
  legacy_line_id text,                                   -- the old "line-<time>-<random>" id; null if the old line had none
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  order_id uuid NOT NULL,
  submission_id uuid NOT NULL,
  menu_item_id uuid NOT NULL,                            -- no foreign key on purpose: snapshots must survive menu deletion
  size_id uuid NOT NULL,
  item_name text NOT NULL,
  size_name text NOT NULL,                               -- snapshots, as before
  unit_price numeric NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  subtotal numeric GENERATED ALWAYS AS (unit_price * quantity) STORED,
  station text NOT NULL DEFAULT 'kitchen' CHECK (station IN ('kitchen','bar')),
  note text CHECK (note IS NULL OR length(note) <= 200),
  added_by_device_id uuid,                               -- who added the line (customer ordering); no foreign key on purpose,
                                                         -- so pruning old devices never deletes billed history
  status text NOT NULL CHECK (status IN ('held','pending','preparing','ready','served','cancelled')),
  batch_id uuid,
  placed_at timestamptz NOT NULL DEFAULT now(),
  preparing_started_at timestamptz,
  ready_at timestamptz,
  served_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text,
  CONSTRAINT order_items_order_fk FOREIGN KEY (order_id, business_id)
    REFERENCES public.orders (id, business_id) ON DELETE CASCADE,
  CONSTRAINT order_items_submission_fk FOREIGN KEY (submission_id, business_id)
    REFERENCES public.order_submissions (id, business_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS order_items_business_station_status_idx ON public.order_items (business_id, station, status);
CREATE INDEX IF NOT EXISTS order_items_order_idx ON public.order_items (order_id, seq);

-- ---------------------------------------------------------------------------------------------
-- Backfill: turn every order's JSON lines into rows. Used by this migration and by the cutover
-- importer (scripts/migrate/import.mjs). It skips orders that already have rows, so it is safe to run
-- again, for example to catch orders the previous app version changed during a deploy.
--
-- Every imported line gets a fresh UUID and its old id is kept in legacy_line_id (null when the old
-- line had none), because the old ids are not UUIDs and are sometimes missing (decision D28).
-- Each order gets one submission, "import-<order id>", acting as the restaurant's owner.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.backfill_order_items()
RETURNS TABLE (orders_converted integer, lines_created integer)
LANGUAGE plpgsql AS $fn$
DECLARE
  n_orders integer := 0;
  n_lines integer := 0;
  bad_status text;
BEGIN
  -- A status this code does not know would be hidden by a default; stop and say so instead.
  SELECT string_agg(DISTINCT coalesce(e.elem->>'status', 'pending'), ', ')
    INTO bad_status
    FROM public.orders o
    CROSS JOIN LATERAL jsonb_array_elements(o.items) AS e(elem)
   WHERE jsonb_typeof(o.items) = 'array'
     AND NOT EXISTS (SELECT 1 FROM public.order_items i WHERE i.order_id = o.id)
     AND coalesce(e.elem->>'status', 'pending') NOT IN ('pending','preparing','ready','served');
  IF bad_status IS NOT NULL THEN
    RAISE EXCEPTION 'backfill_order_items: unknown line status in orders.items: %', bad_status;
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _backfill_subs (order_id uuid PRIMARY KEY, submission_id uuid NOT NULL) ON COMMIT DROP;
  TRUNCATE _backfill_subs;

  WITH todo AS (
    SELECT o.id, o.business_id, o.created_at, b.user_id AS owner_id
      FROM public.orders o
      JOIN public.business_information b ON b.id = o.business_id
     WHERE jsonb_typeof(o.items) = 'array'
       AND NOT EXISTS (SELECT 1 FROM public.order_items i WHERE i.order_id = o.id)
  ), subs AS (
    INSERT INTO public.order_submissions
      (business_id, order_id, actor_user_id, source, status, client_request_id, payload_hash, created_at, decided_at)
    SELECT business_id, id, owner_id, 'staff', 'accepted', 'import-' || id::text, 'import', created_at, created_at
      FROM todo
    RETURNING id, order_id
  )
  INSERT INTO _backfill_subs (order_id, submission_id) SELECT order_id, id FROM subs;
  GET DIAGNOSTICS n_orders = ROW_COUNT;

  INSERT INTO public.order_items
    (legacy_line_id, business_id, order_id, submission_id, menu_item_id, size_id, item_name, size_name,
     unit_price, quantity, station, status, placed_at, preparing_started_at, served_at)
  SELECT nullif(e.elem->>'line_id', ''),
         o.business_id, o.id, s.submission_id,
         (e.elem->>'menu_item_id')::uuid, (e.elem->>'size_id')::uuid,
         e.elem->>'item_name', e.elem->>'size_name',
         (e.elem->>'unit_price')::numeric, (e.elem->>'quantity')::integer,
         'kitchen', coalesce(e.elem->>'status', 'pending'), o.created_at,
         nullif(e.elem->>'preparing_started_at', '')::timestamptz,
         nullif(e.elem->>'served_at', '')::timestamptz
    FROM _backfill_subs s
    JOIN public.orders o ON o.id = s.order_id
    CROSS JOIN LATERAL jsonb_array_elements(o.items) WITH ORDINALITY AS e(elem, ord)
   ORDER BY o.id, e.ord;
  GET DIAGNOSTICS n_lines = ROW_COUNT;

  RETURN QUERY SELECT n_orders, n_lines;
END
$fn$;

-- ---------------------------------------------------------------------------------------------
-- Check the conversion, order by order. Rows with kind 'error' mean the conversion lost or changed
-- something (a different number of lines, or a different sum of unit price x quantity). Rows with
-- kind 'warning' are differences that were already in the old data: the order's stored subtotal does
-- not equal the sum of its own lines. They are reported, never changed.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_order_items()
RETURNS TABLE (order_id uuid, kind text, problem text, expected numeric, found numeric)
LANGUAGE sql STABLE AS $fn$
  WITH json_side AS (
    SELECT o.id, o.subtotal AS stored_subtotal,
           CASE WHEN jsonb_typeof(o.items) = 'array' THEN jsonb_array_length(o.items) ELSE 0 END AS n_lines,
           coalesce((SELECT sum((e->>'unit_price')::numeric * (e->>'quantity')::integer)
                       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END) e), 0) AS line_sum
      FROM public.orders o
  ), row_side AS (
    SELECT i.order_id, count(*) AS n_lines, coalesce(sum(i.subtotal), 0) AS line_sum
      FROM public.order_items i
     WHERE i.status NOT IN ('held','cancelled')
     GROUP BY i.order_id
  )
  SELECT j.id, 'error', 'line count differs', j.n_lines::numeric, coalesce(r.n_lines, 0)::numeric
    FROM json_side j LEFT JOIN row_side r ON r.order_id = j.id
   WHERE j.n_lines <> coalesce(r.n_lines, 0)
  UNION ALL
  SELECT j.id, 'error', 'sum of lines differs', j.line_sum, coalesce(r.line_sum, 0)
    FROM json_side j LEFT JOIN row_side r ON r.order_id = j.id
   WHERE j.line_sum <> coalesce(r.line_sum, 0)
  UNION ALL
  SELECT j.id, 'warning', 'stored subtotal differs from its own lines (already so before the conversion)', j.stored_subtotal, j.line_sum
    FROM json_side j
   WHERE abs(j.stored_subtotal - j.line_sum) > 0.005
$fn$;

-- Convert what is there now and stop the migration if the conversion did not come out equal.
DO $$
DECLARE
  converted record;
  n_errors integer;
BEGIN
  SELECT * INTO converted FROM public.backfill_order_items();
  RAISE NOTICE '013: converted % order(s) into % line row(s)', converted.orders_converted, converted.lines_created;
  SELECT count(*) INTO n_errors FROM public.verify_order_items() WHERE kind = 'error';
  IF n_errors > 0 THEN
    RAISE EXCEPTION '013: % order(s) did not convert equally; run SELECT * FROM public.verify_order_items() to see them', n_errors;
  END IF;
END
$$;

COMMIT;
