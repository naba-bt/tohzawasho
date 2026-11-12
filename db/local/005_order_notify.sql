-- Replaces Supabase Realtime for orders. The payload is only ids because NOTIFY is limited to
-- 8000 bytes and orders.items can be large; the listener fetches the full row.
CREATE OR REPLACE FUNCTION public.notify_order_change() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify(
    'order_changes',
    json_build_object('op', TG_OP, 'id', NEW.id, 'business_id', NEW.business_id)::text
  );
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS orders_notify_change ON public.orders;
CREATE TRIGGER orders_notify_change
  AFTER INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.notify_order_change();
