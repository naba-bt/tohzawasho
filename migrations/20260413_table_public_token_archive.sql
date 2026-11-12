-- Stable table QR tokens and table archiving. Safe to re-run.
-- Run this on Supabase BEFORE deploying the code that uses /t/<token> URLs.

ALTER TABLE public.restaurant_tables
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS public_token text;

-- Existing tables get a token once; later runs leave them alone.
UPDATE public.restaurant_tables
SET public_token = substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)
WHERE public_token IS NULL;

ALTER TABLE public.restaurant_tables
  ALTER COLUMN public_token SET DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
  ALTER COLUMN public_token SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS restaurant_tables_public_token_key
  ON public.restaurant_tables (public_token);
