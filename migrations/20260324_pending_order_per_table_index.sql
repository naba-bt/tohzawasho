-- Enforce at most one active (pending) order per table.
-- This protects against race conditions in create/switch flows.

CREATE UNIQUE INDEX IF NOT EXISTS orders_one_pending_order_per_table_idx
ON public.orders (table_id)
WHERE payment_status = 'pending';
