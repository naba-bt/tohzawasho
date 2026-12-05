-- 056_profile_scope_check.sql
-- Ties each role to a restaurant, in the database: staff (waiter, kitchen, bar) and restaurant admins have an
-- employer; platform roles (super-admin, platform-admin) have none. A restaurant owner is not constrained: its
-- restaurant is found through business_information.user_id, not through employer_business_id.
--
-- This was split out of 046_admin_roles (which now only widens the role CHECK). Why it is separate and guarded:
--   * deploy.sh applies every new file to production when `development` deploys, and a failing migration blocks
--     that deploy. So this file checks the existing rows FIRST. If any row would break the rule it does NOT add the
--     constraint, says so (WARNING) and carries on; the deploy is not held up. The app enforces the same rule when
--     it creates an account (lib/auth/accounts.ts, lib/auth/invites.ts), so nothing is less safe than before.
--   * Even `NOT VALID` makes a later update to an old bad row fail, so it is added fully validated, only when
--     there is nothing to validate.
--
-- If it was skipped: look at the rows below, repair them by hand (an operator decision per row: the right employer,
-- or remove the account), then run the DO block again (it is safe to run again).
--
--   SELECT id, role, employer_business_id FROM public.user_profiles
--    WHERE (role IN ('waiter','kitchen','bar','restaurant-admin') AND employer_business_id IS NULL)
--       OR (role IN ('super-admin','platform-admin') AND employer_business_id IS NOT NULL);
--
-- Behaviour to know about: user_profiles.employer_business_id is ON DELETE SET NULL (007). With this constraint, deleting a
-- restaurant that still has staff or admins FAILS (the SET NULL would break the rule) instead of leaving them with no
-- restaurant. Remove or move the staff first. Nothing in the app deletes a restaurant that has staff: a rejected
-- signup deletes an owner who was never approved and so has none.
--
-- The previous app version only writes valid rows (it always sets the employer for staff and never for the super
-- admin), so it runs unchanged against this constraint. Rolling back the app needs no schema change.

DO $$
DECLARE
  bad integer;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_profiles_scope_check' AND conrelid = 'public.user_profiles'::regclass) THEN
    RETURN;
  END IF;

  SELECT count(*) INTO bad FROM public.user_profiles
   WHERE NOT (
     (role IN ('waiter','kitchen','bar','restaurant-admin') AND employer_business_id IS NOT NULL)
     OR (role IN ('super-admin','platform-admin') AND employer_business_id IS NULL)
     OR role = 'restaurant-owner'
   );

  IF bad > 0 THEN
    RAISE WARNING '056_profile_scope_check: % user_profiles row(s) break the role/restaurant rule; the constraint was NOT added. See the query in db/local/056_profile_scope_check.sql, repair, then run this block again.', bad;
    RETURN;
  END IF;

  ALTER TABLE public.user_profiles
    ADD CONSTRAINT user_profiles_scope_check
    CHECK (
      (role IN ('waiter','kitchen','bar','restaurant-admin') AND employer_business_id IS NOT NULL)
      OR (role IN ('super-admin','platform-admin') AND employer_business_id IS NULL)
      OR role = 'restaurant-owner'
    );
END
$$;
