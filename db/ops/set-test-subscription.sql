-- db/ops/set-test-subscription.sql
-- Puts the TEST restaurant's subscription into one state (trial, days of grace, access stopped...), so the plans can be tried on
-- a real server without waiting for the days to pass (docs/subscription-pilot.md). It is an operations script, NOT a migration:
-- it lives outside db/local, which deploy.sh applies to every database on every deploy.
--
-- It only touches a restaurant whose name starts with TEST. On a dev database (its name says dev, test, rehearsal or scratch)
-- any restaurant will do. Everything else is refused before a row is written, so a typo in the e-mail can never end the access
-- of a real restaurant. The first NOTICE names the database and says which of the two rules is in force; the second names the
-- restaurant it took.
--
--   ssh <server> docker exec -i tohzawasho-db psql -U <db user> -d <db name> -v ON_ERROR_STOP=1 \
--       -v owner_email='<the test owner login email>' -v state=grace < db/ops/set-test-subscription.sql
--
--   state            what the restaurant is afterwards
--   check            nothing changes: it only says how things are
--   trial            free trial, first day
--   trial_ending     free trial, the first day of the reminder (7 days left)
--   premium          Premium, monthly, 15 days left
--   due_soon         Premium, the first day of the reminder (7 days left)
--   grace            Premium ended yesterday: the first of the 7 days of grace
--   last_day         the last day of grace
--   expired          access stopped today
--   closed_long      access stopped more than 30 days ago: paying starts a new period
--   basic            Basic, monthly, 15 days left
--   moved_to_basic   Basic since this moment: bills that are open now can still be settled for 7 days
--   no_end           Premium with no end date, as every restaurant is before go-live. Finish with this one.
--
-- Its unpaid invoices are cancelled, because they were priced for the old dates. Payments and paid invoices stay.
-- It also says whether any OTHER restaurant would lose something if the plans were switched on now.

SELECT set_config('pilot.owner_email', :'owner_email', false), set_config('pilot.state', :'state', false);

DO $$
DECLARE
  owner_login text := current_setting('pilot.owner_email');
  wanted      text := current_setting('pilot.state');
  any_name    boolean := current_database() ~* '(dev|test|rehearsal|scratch)';
  today       date := public.billing_today();
  biz         uuid;
  biz_name    text;
  sub         public.subscriptions%ROWTYPE;
  new_plan    text := 'premium';
  new_until   date;
  new_trial   date;
  new_basic   timestamptz;
  cancelled   integer := 0;
  others      text;
BEGIN
  IF any_name THEN
    RAISE NOTICE 'Database "%": by its name a dev database, so ANY restaurant is accepted.', current_database();
  ELSE
    RAISE NOTICE 'Database "%": only a restaurant whose name starts with TEST is accepted.', current_database();
  END IF;

  SELECT b.id, p.business_name INTO biz, biz_name
    FROM public.users u
    JOIN public.user_profiles p ON p.id = u.id AND p.role = 'restaurant-owner'
    JOIN public.business_information b ON b.user_id = u.id
   WHERE lower(u.email) = lower(owner_login);
  IF biz IS NULL THEN
    RAISE EXCEPTION 'No restaurant whose owner signs in as %. Nothing was changed.', owner_login;
  END IF;
  IF biz_name NOT LIKE 'TEST%' AND NOT any_name THEN
    RAISE EXCEPTION 'Refused: the name "%" does not start with TEST. Nothing was changed.', biz_name;
  END IF;

  SELECT * INTO sub FROM public.subscriptions WHERE business_id = biz FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '% has no subscription. Nothing was changed.', biz_name;
  END IF;
  RAISE NOTICE '% was: %, %, paid until %, trial until %, next plan %.', biz_name, sub.plan, sub.period, sub.paid_until,
    COALESCE(sub.trial_ends_on::text, 'none'), COALESCE(sub.pending_plan, 'the same');

  IF wanted <> 'check' THEN
    CASE wanted
      WHEN 'trial'          THEN new_until := (today + interval '2 months' - interval '1 day')::date; new_trial := new_until;
      WHEN 'trial_ending'   THEN new_until := today + 6; new_trial := new_until;
      WHEN 'premium'        THEN new_until := today + 14;
      WHEN 'due_soon'       THEN new_until := today + 6;
      WHEN 'grace'          THEN new_until := today - 1;
      WHEN 'last_day'       THEN new_until := today - 7;
      WHEN 'expired'        THEN new_until := today - 8;
      WHEN 'closed_long'    THEN new_until := today - 39;
      WHEN 'basic'          THEN new_until := today + 14; new_plan := 'basic';
      WHEN 'moved_to_basic' THEN new_until := today + 14; new_plan := 'basic'; new_basic := clock_timestamp();
      WHEN 'no_end'         THEN new_until := DATE '2099-12-31';
      ELSE RAISE EXCEPTION 'Unknown state "%". Nothing was changed. The states are listed at the top of this file.', wanted;
    END CASE;

    UPDATE public.subscription_invoices
       SET status = 'void', voided_at = now(), void_reason = 'Trial run: the dates were moved'
     WHERE business_id = biz AND status = 'unpaid';
    GET DIAGNOSTICS cancelled = ROW_COUNT;

    UPDATE public.subscriptions
       SET plan = new_plan, period = 'monthly', paid_until = new_until, trial_ends_on = new_trial, grace_days = 7,
           pending_plan = NULL, pending_period = NULL, pending_from = NULL, cancelled_at = NULL, basic_since = new_basic,
           expiry_handled_for = NULL, renewal_day = NULL, updated_at = now()
     WHERE business_id = biz;
    RAISE NOTICE '% is now: %. %, paid until %. Unpaid invoices cancelled: %.', biz_name, wanted, new_plan, new_until, cancelled;
  END IF;

  -- Before go-live every real restaurant is on Premium without an end date, so switching the plans on changes nothing for them.
  SELECT string_agg(p.business_name, ', ' ORDER BY p.business_name) INTO others
    FROM public.business_information b
    JOIN public.user_profiles p ON p.id = b.user_id
    LEFT JOIN public.subscriptions s ON s.business_id = b.id
   WHERE b.id <> biz AND p.business_name NOT LIKE 'TEST%'
     AND (s.business_id IS NULL OR s.plan <> 'premium' OR s.paid_until < DATE '2099-12-31' OR s.pending_plan IS NOT NULL);
  IF others IS NULL THEN
    RAISE NOTICE 'Every other restaurant is on Premium without an end date: switching the plans on changes nothing for them.';
  ELSE
    RAISE WARNING 'DO NOT SWITCH THE PLANS ON: these restaurants are not on Premium without an end date: %', others;
  END IF;
END
$$;
