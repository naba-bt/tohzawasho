-- 059_takeaway_finish.sql
-- A takeaway can be paid before it is made (pay up front) or after it is handed over (pay on collection).
--
-- A table's bill is closed by the payment, which is only taken once every dish has been served. A takeaway may be paid
-- first, so the payment alone must not close it: it has to stay in the kitchen's and the bar's queues until the last dish is
-- served. So a takeaway is finished (payment_status 'completed') when BOTH are true: a payment is recorded, and no dish is
-- still waiting to be served. The payment code finishes it when it is paid after the last dish was served; this trigger
-- finishes it when the last dish is served after it was paid (or the last waiting dish is cancelled).
--
-- EXPAND step, safe to run again. Table orders are never touched (kind = 'takeaway' only), and the previous app version never
-- creates a takeaway, so for it nothing changes.

BEGIN;

CREATE OR REPLACE FUNCTION public.finish_paid_takeaway()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  UPDATE public.orders o
     SET payment_status = 'completed', updated_at = now()
   WHERE o.id = NEW.order_id AND o.business_id = NEW.business_id
     AND o.kind = 'takeaway' AND o.payment_status = 'pending'
     AND EXISTS (SELECT 1 FROM public.payments p WHERE p.order_id = o.id AND p.business_id = o.business_id)
     AND NOT EXISTS (
       SELECT 1 FROM public.order_items i
        WHERE i.order_id = o.id AND i.business_id = o.business_id AND i.status IN ('pending', 'preparing', 'ready'));
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS order_items_finish_takeaway ON public.order_items;
CREATE TRIGGER order_items_finish_takeaway
  AFTER UPDATE OF status ON public.order_items
  FOR EACH ROW
  WHEN (NEW.status IN ('served', 'cancelled') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.finish_paid_takeaway();

COMMIT;
