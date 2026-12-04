-- 043_admin_roles.sql
-- Adds the two sub-admin roles: `platform-admin` (platform sub admin) and `restaurant-admin`
-- (restaurant sub admin). The existing roles keep their names: `super-admin` is the platform owner,
-- `restaurant-owner` the restaurant owner. The role -> permission map is in lib/auth/permissions.ts.
--
-- EXPAND step, the same shape as 014_bar_role.sql: it only widens a CHECK, so the previous app version
-- still runs and no existing row can fail it. The previous version treats an unfamiliar role as no access
-- (requireRole is an allowlist), but it does not know these roles, so nothing may CREATE one until the
-- release with lib/auth/permissions.ts is live and is the rollback target. The app enforces that with
-- ADMIN_ROLES_ENABLED (off by default). Turn it on only when that is true.
--
-- Deliberately NOT here: a CHECK tying each role to a restaurant (staff and restaurant admins have an
-- employer, platform roles have none). Even as NOT VALID it rejects later updates to old rows that break
-- it, so it needs the preflight query below run against production data first, and its own migration.
-- Until then the app enforces the same rule when it creates an account (lib/auth/accounts.ts).
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.user_profiles DROP CONSTRAINT IF EXISTS user_profiles_role_check;
ALTER TABLE public.user_profiles
  ADD CONSTRAINT user_profiles_role_check
  CHECK (role = ANY (ARRAY[
    'super-admin','platform-admin',
    'restaurant-owner','restaurant-admin',
    'waiter','kitchen','bar'
  ]));

COMMIT;

-- Preflight for the later scope migration (expect no rows):
--
--   SELECT id, role, employer_business_id FROM public.user_profiles
--    WHERE (role IN ('waiter','kitchen','bar','restaurant-admin') AND employer_business_id IS NULL)
--       OR (role IN ('super-admin','platform-admin') AND employer_business_id IS NOT NULL);
