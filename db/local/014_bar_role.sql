-- 014_bar_role.sql
-- Adds the `bar` staff role (plan phase 2, section 5). The waiter role stays exactly as it is.
--
-- EXPAND step (plan 14.9, D29, D30): it only widens a CHECK, so the previous app version still runs.
-- But the RECORDS this allows are not safe for a rolled-back app: the old code does not refuse an
-- unfamiliar role everywhere (F18). Phase 2a (role allowlists on every mutation) fixed that in the
-- app. Nothing may CREATE a `bar` user until the release with phase 2a is live and is the rollback
-- target. The app enforces that with the BAR_ROLE_ENABLED switch (off by default), and
-- createWaiter refuses `bar` while it is off. Turn it on only when that is true.
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.user_profiles DROP CONSTRAINT IF EXISTS user_profiles_role_check;
ALTER TABLE public.user_profiles
  ADD CONSTRAINT user_profiles_role_check
  CHECK (role = ANY (ARRAY['super-admin','restaurant-owner','waiter','kitchen','bar']));

COMMIT;
