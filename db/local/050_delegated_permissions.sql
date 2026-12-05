-- 050_delegated_permissions.sql
-- Owner-configurable permissions (plan phase 1b). New tables only; no existing row or column changes, so the
-- previous app version runs unchanged (it never reads them).
--
--   business_role_permissions  a restaurant owner's grants: "waiters of this restaurant may close a table". A row means
--                              granted; removing the row returns to the default. Grants only widen. Removed with the
--                              restaurant (ON DELETE CASCADE).
--   platform_role_permissions  the super admin's grants to platform admins ("may suspend restaurants"). It has no
--                              business column on purpose: a platform grant can never be read for a restaurant.
--   permission_audit_log       who switched which permission on or off for which role, and when. No foreign keys, so
--                              the history outlives the restaurant and the people in it.
--
-- Which permissions may be granted at all, and to which role, is a ceiling in code (DELEGABLE in
-- lib/auth/permissions.ts); the database only keeps the choices. App flag DELEGATED_PERMISSIONS_ENABLED (off by
-- default) decides whether stored grants are honoured.
--
-- Safe to run again.

BEGIN;

CREATE TABLE IF NOT EXISTS public.business_role_permissions (
  business_id uuid NOT NULL REFERENCES public.business_information(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('restaurant-owner','restaurant-admin','waiter','kitchen','bar')),
  permission  text NOT NULL,
  granted_by  uuid,
  granted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, role, permission)
);

CREATE TABLE IF NOT EXISTS public.platform_role_permissions (
  role        text NOT NULL CHECK (role = 'platform-admin'),
  permission  text NOT NULL,
  granted_by  uuid,
  granted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (role, permission)
);

CREATE TABLE IF NOT EXISTS public.permission_audit_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid,
  actor_role  text,
  business_id uuid,
  role        text NOT NULL,
  permission  text NOT NULL,
  granted     boolean NOT NULL
);
CREATE INDEX IF NOT EXISTS permission_audit_log_business_idx ON public.permission_audit_log (business_id, at DESC);

COMMIT;
