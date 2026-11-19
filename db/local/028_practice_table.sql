-- 028_practice_table.sql
-- The practice table (plan 9.6, E64, S23). Phase 8a, part 3a. An owner presses "Try it", a pretend table named
-- TEST gets a pretend order, and the kitchen, the bar and the owner's To serve list rehearse the whole flow
-- on it. It is never billed and never counted in reports.
--
-- EXPAND step (plan 14.9, D29): two columns with a constant default and three functions. The previous app
-- version ignores them. Nothing writes a practice row until an owner presses the button.
--
-- WHY THE RULES LIVE IN THE DATABASE. A practice order is a real order (real lines, real station queues, a
-- real batch), because the point is to rehearse the real thing. So "never billed, never in a report" cannot
-- depend on every report and every payment path remembering a filter. Instead a practice order can never
-- leave 'pending': nothing can mark it completed or written off, and no payment can be recorded for it.
-- Every revenue, receipt and transaction query reads completed orders or payments, so none of them can
-- ever see one. The practice table itself is archived and inactive, which every table list already hides.
--
--   restaurant_tables.is_test  marks the one practice table of a restaurant (a partial unique index).
--   orders.is_test             set by the database from the table, on insert; moving an order to or from
--                              the practice table is refused, so a real bill cannot turn into practice.
--   end_practice               deletes practice orders (their lines and submissions go with them). The
--                              owner's "End practice" calls it for one restaurant; the tick calls it for
--                              every restaurant for practice orders older than 3 hours.
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.restaurant_tables ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS restaurant_tables_one_practice ON public.restaurant_tables (business_id) WHERE is_test;

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false;
-- end_practice finds its rows through this, so a quiet tick is an index probe and not a scan of all orders.
CREATE INDEX IF NOT EXISTS orders_practice_idx ON public.orders (business_id) WHERE is_test;

-- An order is a practice order exactly when its table is the practice table.
CREATE OR REPLACE FUNCTION public.orders_set_practice() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  on_practice boolean;
BEGIN
  SELECT t.is_test INTO on_practice FROM public.restaurant_tables t WHERE t.id = NEW.table_id;
  on_practice := coalesce(on_practice, false);
  IF TG_OP = 'UPDATE' AND NEW.is_test IS DISTINCT FROM on_practice THEN
    RAISE EXCEPTION 'A practice order cannot be moved to or from a real table';
  END IF;
  NEW.is_test := on_practice;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orders_set_practice ON public.orders;
CREATE TRIGGER orders_set_practice
  BEFORE INSERT OR UPDATE OF table_id ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_set_practice();

-- A practice order stays pending until it is deleted: it cannot be paid, completed or written off.
CREATE OR REPLACE FUNCTION public.orders_refuse_practice_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.is_test AND NEW.payment_status <> 'pending' THEN
    RAISE EXCEPTION 'A practice order cannot be paid or written off';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orders_refuse_practice_payment ON public.orders;
CREATE TRIGGER orders_refuse_practice_payment
  BEFORE UPDATE OF payment_status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_refuse_practice_payment();

CREATE OR REPLACE FUNCTION public.payments_refuse_practice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.orders o WHERE o.id = NEW.order_id AND o.is_test) THEN
    RAISE EXCEPTION 'A practice order cannot be paid';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS payments_refuse_practice ON public.payments;
CREATE TRIGGER payments_refuse_practice
  BEFORE INSERT ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.payments_refuse_practice();

-- Deletes practice orders: one restaurant's (p_business) or everyone's (null), only those whose newest line
-- is at least p_older_than old (the age is read from the lines' placed_at, which is a plain now(), and not
-- from orders.created_at, whose default is a timestamp without a zone). A practice order has no payment (the trigger above), so nothing else points at it
-- except its lines and submissions, which are deleted with it, and a table session, which only forgets it.
-- Returns how many orders it deleted.
CREATE OR REPLACE FUNCTION public.end_practice(p_business uuid DEFAULT NULL, p_older_than interval DEFAULT interval '0')
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  removed integer;
BEGIN
  WITH gone AS (
    DELETE FROM public.orders o
     WHERE o.is_test
       AND (p_business IS NULL OR o.business_id = p_business)
       AND NOT EXISTS (
         SELECT 1 FROM public.order_items i
          WHERE i.order_id = o.id AND i.placed_at > now() - p_older_than
       )
    RETURNING 1
  )
  SELECT count(*) INTO removed FROM gone;
  RETURN removed;
END;
$$;

COMMIT;
