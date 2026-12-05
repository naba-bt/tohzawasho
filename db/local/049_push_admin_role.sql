-- 049_push_admin_role.sql
-- A restaurant admin can turn on notifications on their own devices, the same as the owner. The device's role
-- is stored with the subscription (037), and its CHECK does not know `restaurant-admin` yet, so saving one
-- would fail.
--
-- EXPAND step: it only widens the CHECK, so the previous app version still runs and no existing row can fail it.
-- The app does not let anyone hold the admin role until ADMIN_ROLES_ENABLED is on (see 046_admin_roles).
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_role_check;
ALTER TABLE public.push_subscriptions
  ADD CONSTRAINT push_subscriptions_role_check
  CHECK (role IN ('restaurant-owner', 'restaurant-admin', 'waiter', 'kitchen', 'bar'));

COMMIT;
