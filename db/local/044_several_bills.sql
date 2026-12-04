-- 042_several_bills.sql
-- Several groups at one table, each with its own bill (plan next-party 4.4, owner decisions D1 to D31). Next-party PR 5.
--
-- Until now a table could hold ONE unpaid bill and ONE live group. From here it can hold several unpaid bills, one
-- group ordering ('open'), one group starting ('draft' or 'awaiting_staff'), and any number of groups that have stopped
-- ordering and are paying ('settling'). A settling group keeps its phones (read only) and its bill until the bill is
-- paid or written off.
--
-- EXPAND step, safe for the previous app version (next-party PR 3 and 4): that code finds every bill by its id, reads
-- several bills per table, refuses any owner's answer that does not name its bill (plan 6.3), treats 'settling' as
-- "not ordering", and its expiry sweep closes settling groups. It is NOT safe for anything older, so this migration ships
-- in a later release than PR 3 and PR 4 (plan section 5).
--
-- Safe to run again.

BEGIN;

-- 1. A group that has stopped ordering and is paying. It closes as paid, unpaid_walkout, idle, owner_reset or
--    table_replaced, as any group does; the close_reason check is unchanged.
ALTER TABLE public.table_sessions DROP CONSTRAINT IF EXISTS table_sessions_status_check;
ALTER TABLE public.table_sessions ADD CONSTRAINT table_sessions_status_check
  CHECK (status IN ('draft','awaiting_staff','open','settling','closed'));

-- 2. One live group per table becomes two limits: one group STARTING (draft or waiting for the owner's Accept) and one
--    group ORDERING (open). A settling group is not limited. Concurrent first Adds still fail on the second insert.
DROP INDEX IF EXISTS public.table_sessions_one_live_per_table;
CREATE UNIQUE INDEX IF NOT EXISTS table_sessions_one_starting_per_table
  ON public.table_sessions (table_id) WHERE status IN ('draft','awaiting_staff');
CREATE UNIQUE INDEX IF NOT EXISTS table_sessions_one_ordering_per_table
  ON public.table_sessions (table_id) WHERE status = 'open';

-- 3. A table can hold several unpaid bills. The reads that used the one-bill index keep a plain one.
DROP INDEX IF EXISTS public.orders_one_pending_order_per_table_idx;
CREATE INDEX IF NOT EXISTS orders_pending_by_table_idx ON public.orders (table_id) WHERE payment_status = 'pending';

-- 4. Is this group's bill empty? Its OWN bill, not "the table's": at a table with two bills the table's bill is someone
--    else's. A group from before bills were linked (no order_id) falls back to the table's bill only while it is the
--    table's only unpaid bill. Only an ordering ('open') group can be empty (a settling group is never empty_timeout).
CREATE OR REPLACE FUNCTION public.table_session_empty_since(s public.table_sessions)
RETURNS timestamptz LANGUAGE sql STABLE AS $fn$
  SELECT CASE
           WHEN s.status = 'open' AND s.first_sent_at IS NOT NULL AND o.id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM public.order_items i WHERE i.order_id = o.id AND i.status <> 'cancelled')
                AND o.agrees
           THEN coalesce((SELECT max(i.cancelled_at) FROM public.order_items i WHERE i.order_id = o.id), s.first_sent_at)
         END
    FROM (SELECT 1) one
    LEFT JOIN LATERAL (
      SELECT id, public.order_lines_fingerprint_json(items) = public.order_lines_fingerprint_rows(id) AS agrees
        FROM public.orders
       WHERE business_id = s.business_id AND payment_status = 'pending'
         AND (id = s.order_id
              OR (s.order_id IS NULL AND table_id = s.table_id
                  AND (SELECT count(*) FROM public.orders x
                        WHERE x.business_id = s.business_id AND x.table_id = s.table_id AND x.payment_status = 'pending') = 1))
       LIMIT 1) o ON true
$fn$;

-- 5. Why has this session run out, if it has? As before, plus: a settling group (paying) is idle after
--    session_idle_minutes and is never "empty" (it has finished ordering; its bill is what is left).
CREATE OR REPLACE FUNCTION public.table_session_expiry_reason(s public.table_sessions)
RETURNS text LANGUAGE sql STABLE AS $fn$
  SELECT CASE s.status
    WHEN 'closed' THEN 'closed'
    WHEN 'settling' THEN
      CASE WHEN now() > s.last_activity_at + make_interval(mins => coalesce(bs.session_idle_minutes, 120)) THEN 'idle' END
    WHEN 'open' THEN
      CASE
        WHEN now() > s.last_activity_at + make_interval(mins => coalesce(bs.session_idle_minutes, 120)) THEN 'idle'
        WHEN es.t IS NOT NULL AND (
               now() > s.last_activity_at + make_interval(mins => coalesce(bs.empty_session_minutes, 10))
            OR now() > es.t + make_interval(mins => coalesce(bs.empty_session_max_minutes, 30))) THEN 'empty_timeout'
      END
    ELSE
      CASE
        WHEN now() > s.last_activity_at + make_interval(mins => coalesce(bs.draft_idle_minutes, 30))
          OR now() > s.opened_at + make_interval(mins => coalesce(bs.draft_max_minutes, 60)) THEN 'draft_ended'
      END
  END
  FROM (SELECT 1) one
  LEFT JOIN public.business_settings bs ON bs.business_id = s.business_id
  LEFT JOIN LATERAL (SELECT public.table_session_empty_since(s) AS t) es ON true
$fn$;

-- 6. Payment ends the paying bill's group, not the table's (plan 4.4, item 5): when an order becomes 'completed', the
--    groups whose bill it is (ordering or settling) close as 'paid', names and all. A group from before bills were linked
--    (no order_id) still closes as it did, when it is the table's ordering group. A group starting at the table is left
--    alone: it is a new party over an old bill.
CREATE OR REPLACE FUNCTION public.orders_close_session_on_payment()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  UPDATE public.table_sessions
     SET status = 'closed', closed_at = now(), close_reason = 'paid'
   WHERE business_id = NEW.business_id
     AND ((status IN ('open','settling') AND order_id = NEW.id)
          OR (status = 'open' AND order_id IS NULL AND table_id = NEW.table_id));
  RETURN NEW;
END
$fn$;

-- 7. Writing a bill off ends its group too (plan 4.4, item 6), so no code path can leave a group at a table whose bill was
--    written off, and its names go with it (the close trigger of 017 clears them). An 'empty' bill is not covered: it is
--    cleared by the code that closes its group with its own reason (Cancel order, Nobody here, the expiry sweep).
CREATE OR REPLACE FUNCTION public.orders_close_session_on_write_off()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  UPDATE public.table_sessions
     SET status = 'closed', closed_at = now(), close_reason = 'unpaid_walkout'
   WHERE business_id = NEW.business_id AND status IN ('open','settling') AND order_id = NEW.id;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS orders_close_session_on_write_off ON public.orders;
CREATE TRIGGER orders_close_session_on_write_off
  AFTER UPDATE OF payment_status ON public.orders
  FOR EACH ROW WHEN (NEW.payment_status = 'written_off' AND OLD.payment_status <> 'written_off'
                     AND NEW.write_off_reason IS DISTINCT FROM 'empty')
  EXECUTE FUNCTION public.orders_close_session_on_write_off();

-- 8. Moving a bill to another table moves ITS group with it (plan 4.4, item 7), and nothing else: the target table may have
--    groups of its own, so none is closed any more. A group from before bills were linked moves when the bill was the
--    table's only unpaid one. Two groups both ORDERING at the target is refused by table_sessions_one_ordering_per_table
--    (the action checks first and says why; this makes a race fail safely).
CREATE OR REPLACE FUNCTION public.orders_move_session_with_table()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  moving uuid[];
BEGIN
  SELECT coalesce(array_agg(id), ARRAY[]::uuid[]) INTO moving FROM public.table_sessions
   WHERE business_id = NEW.business_id AND status IN ('open','settling')
     AND (order_id = OLD.id
          OR (order_id IS NULL AND status = 'open' AND table_id = OLD.table_id
              AND NOT EXISTS (SELECT 1 FROM public.orders x
                               WHERE x.table_id = OLD.table_id AND x.payment_status = 'pending' AND x.id <> NEW.id)));
  IF coalesce(array_length(moving, 1), 0) = 0 THEN
    RETURN NEW;
  END IF;
  UPDATE public.table_sessions SET table_id = NEW.table_id WHERE id = ANY(moving);
  UPDATE public.table_session_devices SET table_id = NEW.table_id WHERE session_id = ANY(moving);
  UPDATE public.table_access_requests SET table_id = NEW.table_id WHERE session_id = ANY(moving);
  RETURN NEW;
END
$fn$;

-- 9. Replacing or archiving a table's QR closes EVERY live group at the table (plan 4.4, item 8; review P2): one that is
--    starting, ordering, or paying. The unpaid bills are left as they are. Resume is taken back as before (021).
CREATE OR REPLACE FUNCTION public.restaurant_tables_close_session()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  UPDATE public.table_sessions
     SET status = 'closed', closed_at = now(), close_reason = 'table_replaced'
   WHERE table_id = NEW.id AND status IN ('draft','awaiting_staff','open','settling');
  PERFORM public.revoke_table_resume(NEW.id);
  RETURN NEW;
END
$fn$;

COMMIT;
