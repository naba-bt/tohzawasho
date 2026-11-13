-- Replace QR must also revoke QRs printed as /menu/<businessId>/<tableId>. Those URLs keep
-- working while legacy_redirect is true; Replace QR sets it to false for that table.
-- Safe to re-run.
ALTER TABLE public.restaurant_tables
  ADD COLUMN IF NOT EXISTS legacy_redirect boolean NOT NULL DEFAULT true;
