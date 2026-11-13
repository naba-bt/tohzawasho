-- Stable table QR tokens, table archiving and legacy-QR switch-off. Safe to re-run.
-- Run this on Supabase BEFORE deploying the code that uses /t/<token> URLs.
-- One transaction: a table inserted while it runs cannot leave a NULL token behind and
-- fail SET NOT NULL half-applied.
BEGIN;

ALTER TABLE public.restaurant_tables
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS public_token text,
  -- Old QRs printed as /menu/<businessId>/<tableId> keep working until Replace QR sets this
  -- to false, so a replaced QR really is revoked.
  ADD COLUMN IF NOT EXISTS legacy_redirect boolean NOT NULL DEFAULT true;

-- Existing tables get a token once; later runs leave them alone.
UPDATE public.restaurant_tables
SET public_token = substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)
WHERE public_token IS NULL;

ALTER TABLE public.restaurant_tables
  ALTER COLUMN public_token SET DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
  ALTER COLUMN public_token SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS restaurant_tables_public_token_key
  ON public.restaurant_tables (public_token);

COMMIT;
