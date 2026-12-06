-- 060_gst_number.sql
-- The restaurant's GST registration number ("GST No"), which the owner types in Settings and which is printed on the
-- bill (the receipt). Optional: empty until the owner fills it in, and an empty field is stored as NULL.
--
-- Expand only: the previous app version never reads or writes this column, so it runs unchanged against it, and rolling
-- the app back needs no schema change. The length limit matches the app's check (lib/billing/gst-number.ts). Safe to
-- run again.

ALTER TABLE public.business_information
  ADD COLUMN IF NOT EXISTS gst_number text CHECK (gst_number IS NULL OR char_length(gst_number) BETWEEN 1 AND 30);
