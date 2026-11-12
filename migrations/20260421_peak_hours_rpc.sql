-- Hourly order/revenue aggregation done in Postgres instead of fetching every
-- order into Node. Uses orders_business_status_created_idx (business_id prefix).
-- Called only from server code via the service role, so execute is revoked from
-- API roles (the function takes an arbitrary business_id and must not be callable
-- by anon/authenticated users).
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

REVOKE EXECUTE ON FUNCTION public.get_peak_hours(uuid, timestamptz, timestamptz, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_peak_hours(uuid, timestamptz, timestamptz, text)
  TO service_role;
