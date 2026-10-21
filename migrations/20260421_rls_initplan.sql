-- Wrap auth.uid() / auth.role() in (select ...) inside RLS policies so Postgres
-- evaluates them once per query (InitPlan) instead of once per row.
-- Behaviour-preserving: only the expression text changes. Fixes the Supabase
-- advisor lint `auth_rls_initplan`. Idempotent (already-wrapped policies are skipped).
DO $$
DECLARE
  p record;
  new_using text;
  new_check text;
  stmt text;
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND (coalesce(qual, '') ~ 'auth\.(uid|role)\(\)' OR coalesce(with_check, '') ~ 'auth\.(uid|role)\(\)')
      AND coalesce(qual, '') || coalesce(with_check, '') !~* 'select auth\.(uid|role)\(\)'
  LOOP
    new_using := regexp_replace(p.qual, 'auth\.(uid|role)\(\)', '(select auth.\1())', 'g');
    new_check := regexp_replace(p.with_check, 'auth\.(uid|role)\(\)', '(select auth.\1())', 'g');
    stmt := format('ALTER POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
    IF new_using IS NOT NULL THEN stmt := stmt || ' USING (' || new_using || ')'; END IF;
    IF new_check IS NOT NULL THEN stmt := stmt || ' WITH CHECK (' || new_check || ')'; END IF;
    EXECUTE stmt;
  END LOOP;
END $$;
