-- From main's migrations/20260421_*.sql, minus the Supabase-only parts (RLS initplan rewrite and the
-- service_role/anon grants). Safe to re-run.

-- Hourly order/revenue aggregation used by the peak-hours analytics (called through rpc()).
CREATE OR REPLACE FUNCTION public.get_peak_hours(
  p_business_id uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_tz text DEFAULT 'UTC'
)
RETURNS TABLE (hour int, order_count bigint, revenue numeric)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT
    extract(hour FROM o.created_at AT TIME ZONE p_tz)::int AS hour,
    count(*) AS order_count,
    coalesce(sum(o.total), 0) AS revenue
  FROM public.orders o
  WHERE o.business_id = p_business_id
    AND o.created_at >= p_start
    AND o.created_at <= p_end
  GROUP BY 1
  ORDER BY 1;
$$;

CREATE INDEX IF NOT EXISTS orders_business_status_created_idx ON public.orders (business_id, payment_status, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_table_idx ON public.orders (table_id);
CREATE INDEX IF NOT EXISTS payments_business_created_idx ON public.payments (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS menu_categories_business_order_idx ON public.menu_categories (business_id, display_order);
CREATE INDEX IF NOT EXISTS menu_items_category_order_idx ON public.menu_items (category_id, display_order);
CREATE INDEX IF NOT EXISTS menu_item_sizes_item_order_idx ON public.menu_item_sizes (item_id, display_order);
CREATE INDEX IF NOT EXISTS user_profiles_employer_idx ON public.user_profiles (employer_business_id) WHERE employer_business_id IS NOT NULL;
