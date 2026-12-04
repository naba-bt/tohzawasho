-- 042_order_line_kind.sql
-- Food or drink, kept on each order line (issue #152: the Best sellers All / Food / Drinks filter).
--
-- Whether a dish is food or a drink is a setting of its menu CATEGORY (menu_categories.kind). It is copied onto the
-- line when the line is placed, like the name, the price and the station, so that moving a dish to another category,
-- changing a category, or deleting a dish never rewrites what was sold. NULL means unknown: every line placed before
-- this release, and a line whose dish could not be found. Nothing fills those in from today's menu (the kind column
-- defaults to 'food', and categories made before it existed only got an automatic guess), so the reports show them
-- under All only.
--
-- EXPAND step: one nullable column, one partial index, two small functions, and the three JSON-to-rows functions of
-- 013 defined again so the kind survives them. The previous app version never reads or writes the column and keeps
-- working. Its JSON copy has no kind, so:
--   - a line the previous app version adds has no kind (unknown);
--   - sync_order_from_json never replaces a stored kind with a missing one: a kind already on the line wins.
-- Safe to run again.

BEGIN;

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS kind_at_order text CHECK (kind_at_order IN ('food', 'drink'));

-- The first line with a recorded kind tells the dashboard from when Food and Drinks are complete: a partial index keeps
-- that lookup (min(placed_at) for a restaurant) an index probe however many lines the restaurant has.
CREATE INDEX IF NOT EXISTS order_items_kind_since_idx
  ON public.order_items (business_id, placed_at) WHERE kind_at_order IS NOT NULL;

-- The kind a new line for this dish gets, right now, for this restaurant: its category's kind. NULL when the dish
-- cannot be found (deleted, or another restaurant's): a line is never refused or lost over its kind.
CREATE OR REPLACE FUNCTION public.effective_kind(p_business_id uuid, p_menu_item_id uuid)
RETURNS text LANGUAGE sql STABLE AS $fn$
  SELECT mc.kind
    FROM public.menu_items mi
    JOIN public.menu_categories mc ON mc.id = mi.category_id
   WHERE mi.id = p_menu_item_id AND mc.business_id = p_business_id
$fn$;

-- The kind a JSON line carries ('kind_at_order'): 'food' or 'drink', anything else is unknown.
CREATE OR REPLACE FUNCTION public.line_kind_from_json(p_line jsonb)
RETURNS text LANGUAGE sql IMMUTABLE AS $fn$
  SELECT CASE WHEN p_line->>'kind_at_order' IN ('food', 'drink') THEN p_line->>'kind_at_order' END
$fn$;

-- The three functions below are 013's, unchanged except that the kind is carried over: a line made from JSON gets the
-- kind its JSON line carries (unknown if none), and a sync keeps a stored kind.

CREATE OR REPLACE FUNCTION public.convert_order_from_json(p_order_id uuid)
RETURNS boolean LANGUAGE plpgsql AS $fn$
DECLARE
  o record;
  owner_id uuid;
  sub_id uuid;
  bad_status text;
BEGIN
  SELECT id, business_id, items, created_at INTO o FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR jsonb_typeof(o.items) <> 'array' THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.order_submissions WHERE order_id = o.id) THEN RETURN false; END IF;

  SELECT string_agg(DISTINCT coalesce(e->>'status', 'pending'), ', ')
    INTO bad_status
    FROM jsonb_array_elements(o.items) e
   WHERE coalesce(e->>'status', 'pending') NOT IN ('pending','preparing','ready','served');
  IF bad_status IS NOT NULL THEN
    RAISE EXCEPTION 'convert_order_from_json: unknown line status in orders.items: %', bad_status;
  END IF;

  SELECT b.user_id INTO owner_id FROM public.business_information b WHERE b.id = o.business_id;
  INSERT INTO public.order_submissions
    (business_id, order_id, actor_user_id, source, status, client_request_id, payload_hash, created_at, decided_at)
  VALUES (o.business_id, o.id, owner_id, 'staff', 'accepted', 'import-' || o.id::text, 'import', o.created_at, o.created_at)
  RETURNING id INTO sub_id;

  INSERT INTO public.order_items
    (legacy_line_id, business_id, order_id, submission_id, menu_item_id, size_id, item_name, size_name,
     unit_price, quantity, station, kind_at_order, status, placed_at, preparing_started_at, served_at)
  SELECT nullif(e.elem->>'line_id', ''), o.business_id, o.id, sub_id,
         (e.elem->>'menu_item_id')::uuid, (e.elem->>'size_id')::uuid,
         e.elem->>'item_name', e.elem->>'size_name',
         (e.elem->>'unit_price')::numeric, (e.elem->>'quantity')::integer,
         'kitchen', public.line_kind_from_json(e.elem), coalesce(e.elem->>'status', 'pending'), o.created_at,
         nullif(e.elem->>'preparing_started_at', '')::timestamptz,
         nullif(e.elem->>'served_at', '')::timestamptz
    FROM jsonb_array_elements(o.items) WITH ORDINALITY AS e(elem, ord)
   ORDER BY e.ord;
  RETURN true;
END
$fn$;

CREATE OR REPLACE FUNCTION public.sync_order_from_json(p_order_id uuid)
RETURNS boolean LANGUAGE plpgsql AS $fn$
DECLARE
  o record;
  owner_id uuid;
  sub_id uuid;
  n_new integer;
BEGIN
  SELECT id, business_id, items, created_at INTO o FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR jsonb_typeof(o.items) <> 'array' THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.order_submissions WHERE order_id = o.id) THEN
    RETURN public.convert_order_from_json(p_order_id);
  END IF;
  IF public.order_lines_fingerprint_json(o.items) = public.order_lines_fingerprint_rows(o.id) THEN RETURN false; END IF;

  CREATE TEMP TABLE IF NOT EXISTS _sync_lines (ord bigint, elem jsonb, row_id uuid) ON COMMIT DROP;
  TRUNCATE _sync_lines;
  INSERT INTO _sync_lines (ord, elem, row_id)
  SELECT j.ord, j.elem,
         (SELECT i.id FROM public.order_items i
           WHERE i.order_id = o.id AND i.status NOT IN ('held','cancelled')
             AND nullif(j.elem->>'line_id', '') IS NOT NULL
             AND (i.id::text = j.elem->>'line_id' OR i.legacy_line_id = j.elem->>'line_id')
           ORDER BY i.seq LIMIT 1)
    FROM jsonb_array_elements(o.items) WITH ORDINALITY AS j(elem, ord);
  -- Two JSON lines must not claim the same row.
  UPDATE _sync_lines s SET row_id = NULL
   WHERE s.row_id IS NOT NULL
     AND s.ord <> (SELECT min(s2.ord) FROM _sync_lines s2 WHERE s2.row_id = s.row_id);

  -- Rows the JSON no longer has: cancelled, kept as history.
  UPDATE public.order_items i
     SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'changed by the previous app version'
   WHERE i.order_id = o.id AND i.status NOT IN ('held','cancelled')
     AND NOT EXISTS (SELECT 1 FROM _sync_lines s WHERE s.row_id = i.id);

  -- Rows the JSON still has: take its values.
  UPDATE public.order_items i
     SET menu_item_id = (s.elem->>'menu_item_id')::uuid,
         size_id = (s.elem->>'size_id')::uuid,
         item_name = s.elem->>'item_name',
         size_name = s.elem->>'size_name',
         unit_price = (s.elem->>'unit_price')::numeric,
         quantity = (s.elem->>'quantity')::integer,
         status = coalesce(s.elem->>'status', 'pending'),
         -- A kind already stored on the line wins: the JSON may come from a version that does not know it.
         kind_at_order = coalesce(i.kind_at_order, public.line_kind_from_json(s.elem)),
         preparing_started_at = coalesce(nullif(s.elem->>'preparing_started_at', '')::timestamptz, i.preparing_started_at),
         served_at = coalesce(nullif(s.elem->>'served_at', '')::timestamptz, i.served_at)
    FROM _sync_lines s
   WHERE s.row_id = i.id;

  -- JSON lines with no row: new rows (a line the previous app added).
  SELECT count(*) INTO n_new FROM _sync_lines WHERE row_id IS NULL;
  IF n_new > 0 THEN
    SELECT b.user_id INTO owner_id FROM public.business_information b WHERE b.id = o.business_id;
    INSERT INTO public.order_submissions
      (business_id, order_id, actor_user_id, source, status, client_request_id, payload_hash, decided_at)
    VALUES (o.business_id, o.id, owner_id, 'staff', 'accepted', 'resync-' || gen_random_uuid()::text, 'resync', now())
    RETURNING id INTO sub_id;
    INSERT INTO public.order_items
      (legacy_line_id, business_id, order_id, submission_id, menu_item_id, size_id, item_name, size_name,
       unit_price, quantity, station, kind_at_order, status, placed_at, preparing_started_at, served_at)
    SELECT nullif(s.elem->>'line_id', ''), o.business_id, o.id, sub_id,
           (s.elem->>'menu_item_id')::uuid, (s.elem->>'size_id')::uuid,
           s.elem->>'item_name', s.elem->>'size_name',
           (s.elem->>'unit_price')::numeric, (s.elem->>'quantity')::integer,
           'kitchen', public.line_kind_from_json(s.elem), coalesce(s.elem->>'status', 'pending'), now(),
           nullif(s.elem->>'preparing_started_at', '')::timestamptz,
           nullif(s.elem->>'served_at', '')::timestamptz
      FROM _sync_lines s WHERE s.row_id IS NULL ORDER BY s.ord;
  END IF;
  RETURN true;
END
$fn$;

CREATE OR REPLACE FUNCTION public.backfill_order_items()
RETURNS TABLE (orders_converted integer, lines_created integer, orders_resynced integer)
LANGUAGE plpgsql AS $fn$
DECLARE
  n_orders integer := 0;
  n_lines integer := 0;
  n_resynced integer := 0;
  bad_status text;
  r record;
BEGIN
  -- A status this code does not know would be hidden by a default; stop and say so instead.
  SELECT string_agg(DISTINCT coalesce(e.elem->>'status', 'pending'), ', ')
    INTO bad_status
    FROM public.orders o
    CROSS JOIN LATERAL jsonb_array_elements(o.items) AS e(elem)
   WHERE jsonb_typeof(o.items) = 'array'
     AND NOT EXISTS (SELECT 1 FROM public.order_submissions s WHERE s.order_id = o.id)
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
       AND NOT EXISTS (SELECT 1 FROM public.order_submissions s WHERE s.order_id = o.id)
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
     unit_price, quantity, station, kind_at_order, status, placed_at, preparing_started_at, served_at)
  SELECT nullif(e.elem->>'line_id', ''),
         o.business_id, o.id, s.submission_id,
         (e.elem->>'menu_item_id')::uuid, (e.elem->>'size_id')::uuid,
         e.elem->>'item_name', e.elem->>'size_name',
         (e.elem->>'unit_price')::numeric, (e.elem->>'quantity')::integer,
         'kitchen', public.line_kind_from_json(e.elem), coalesce(e.elem->>'status', 'pending'), o.created_at,
         nullif(e.elem->>'preparing_started_at', '')::timestamptz,
         nullif(e.elem->>'served_at', '')::timestamptz
    FROM _backfill_subs s
    JOIN public.orders o ON o.id = s.order_id
    CROSS JOIN LATERAL jsonb_array_elements(o.items) WITH ORDINALITY AS e(elem, ord)
   ORDER BY o.id, e.ord;
  GET DIAGNOSTICS n_lines = ROW_COUNT;

  -- Orders converted earlier that the previous app version has changed since.
  FOR r IN
    SELECT o.id FROM public.orders o
     WHERE jsonb_typeof(o.items) = 'array'
       AND EXISTS (SELECT 1 FROM public.order_submissions s WHERE s.order_id = o.id)
       AND NOT EXISTS (SELECT 1 FROM _backfill_subs b WHERE b.order_id = o.id)
  LOOP
    IF public.sync_order_from_json(r.id) THEN n_resynced := n_resynced + 1; END IF;
  END LOOP;

  RETURN QUERY SELECT n_orders, n_lines, n_resynced;
END
$fn$;

COMMIT;
