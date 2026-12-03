-- 041_peak_hours_real_orders.sql
-- Busiest hours counts the orders customers really placed (issue #160).
--
-- get_peak_hours counted every order of the restaurant by the hour it was created. That included practice orders
-- (orders.is_test) and the bills cleared at Nu. 0 because nothing was ever ordered on them (a written-off bill with no
-- amount), so a quiet hour could look busy. It also returned the sum of orders.total of all of them as "revenue".
--
-- What it counts now: orders, by the hour they were created, in the restaurant's time zone (p_tz), except
--   - practice orders,
--   - written-off bills cleared empty: write_off_reason 'empty' and nothing thrown away (no amount). A bill a person
--     wrote off ('owner', 'new_party') is always an order, even when the previous app version wrote it without an
--     amount (written_off_amount is only set by the new code). One the owner reset after dishes were ordered keeps
--     written_off_amount above 0 and is still an order.
-- Unpaid orders are counted: the card shows when people order, not when they pay.
--
-- revenue keeps its place in the result, so the previous app version keeps working, but is now only the total of
-- paid orders (payment_status 'completed'). The app no longer reads it. It is the bill before any discount: when
-- discounts arrive (#159) it must come from payments.total_amount instead, or be dropped in a later contract step.
--
-- Same arguments, same columns, same name: CREATE OR REPLACE changes nothing but the body. Safe to run again.

BEGIN;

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
    coalesce(sum(o.total) FILTER (WHERE o.payment_status = 'completed'), 0) AS revenue
  FROM public.orders o
  WHERE o.business_id = p_business_id
    AND o.created_at >= p_start
    AND o.created_at <= p_end
    AND NOT o.is_test
    AND NOT (o.payment_status = 'written_off' AND o.write_off_reason = 'empty' AND coalesce(o.written_off_amount, 0) = 0)
  GROUP BY 1
  ORDER BY 1;
$$;

COMMIT;
