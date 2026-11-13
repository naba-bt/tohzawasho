-- One business per owner. The app looks the business up with .single(), so a second row for the
-- same owner makes every order and menu call fail with "Business not found".
-- Fresh databases already get this from 001_schema.sql; this file is for databases created before
-- it was added. If it fails, two business_information rows share a user_id: keep one, move or
-- delete the other (check which one has the menu, tables and orders first), then re-run.
-- Safe to re-run.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.business_information'::regclass
      AND conname = 'business_information_user_id_key'
  ) THEN
    ALTER TABLE public.business_information
      ADD CONSTRAINT business_information_user_id_key UNIQUE (user_id);
  END IF;
END
$$;
