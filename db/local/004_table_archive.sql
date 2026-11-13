-- Tables are archived instead of deleted so their orders, token and QR survive.
-- Archiving also sets is_active = false, which the order screens already filter on.
ALTER TABLE public.restaurant_tables
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;
