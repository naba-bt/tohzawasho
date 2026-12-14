-- 065_business_days_allow_empty.sql
-- A day with no sales can be closed, so the owner has a record of a day with none (docs/plans/business-day-close.md, section 4.4).
-- Loosens one check: business_days.orders may be 0. Nothing the previous app version writes breaks, since it never writes this table.
-- Safe to run again.

ALTER TABLE public.business_days DROP CONSTRAINT IF EXISTS business_days_orders_check;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_days_orders_nonneg' AND conrelid = 'public.business_days'::regclass) THEN
    ALTER TABLE public.business_days ADD CONSTRAINT business_days_orders_nonneg CHECK (orders >= 0);
  END IF;
END
$$;
