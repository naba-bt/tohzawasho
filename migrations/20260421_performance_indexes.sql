-- Performance indexes for hot query paths.
-- Postgres does not index foreign keys automatically; these cover the
-- filters/sorts used by analytics, order list, transactions and menu fetches.
-- Safe to re-run (IF NOT EXISTS). On a large live table, run each statement
-- separately with CREATE INDEX CONCURRENTLY instead.

-- Analytics + order list: WHERE business_id = ? AND payment_status = ? [AND created_at range]
CREATE INDEX IF NOT EXISTS orders_business_status_created_idx
  ON public.orders (business_id, payment_status, created_at DESC);

-- Orders per table lookups (.in('table_id', ...)); pending case is already covered
-- by orders_one_pending_order_per_table_idx.
CREATE INDEX IF NOT EXISTS orders_table_idx
  ON public.orders (table_id);

-- Transactions page + analytics date filter on payments
CREATE INDEX IF NOT EXISTS payments_business_created_idx
  ON public.payments (business_id, created_at DESC);

-- Menu fetch chain: categories -> items -> sizes
CREATE INDEX IF NOT EXISTS menu_categories_business_order_idx
  ON public.menu_categories (business_id, display_order);
CREATE INDEX IF NOT EXISTS menu_items_category_order_idx
  ON public.menu_items (category_id, display_order);
CREATE INDEX IF NOT EXISTS menu_item_sizes_item_order_idx
  ON public.menu_item_sizes (item_id, display_order);


-- Staff lookup (owner lookup, business_hours and restaurant_tables are already
-- covered by idx_business_information_user_id, idx_business_hours_business_id and
-- the (business_id, table_number) unique index).
CREATE INDEX IF NOT EXISTS user_profiles_employer_idx
  ON public.user_profiles (employer_business_id)
  WHERE employer_business_id IS NOT NULL;

-- The composite indexes above supersede these single-column ones. Drop once the
-- new indexes exist (uncomment after verifying):
-- DROP INDEX IF EXISTS public.idx_menu_items_category_id;
-- DROP INDEX IF EXISTS public.idx_menu_item_sizes_item_id;
-- DROP INDEX IF EXISTS public.idx_menu_categories_business_id;
