-- 067_subscription_renewal_day.sql
-- What recording and taking back subscription payments needs beyond 066 (docs/plans/subscription-plans.md, sections 5.2 and 7.6).
-- Only adds empty columns: nothing reads them until a payment is recorded, and an older app version ignores them. Safe to run again.
--
-- subscriptions.renewal_day    The day of the month new periods start on, for the 29th to the 31st. A period from 31 January is
--                              followed by one from 28 February; without this the restaurant would stay on the 28th for good.
--                              Empty: the day after paid_until says it.
-- previous_renewal_day, previous_cancelled_at    What a reversal puts back, beside the previous_* columns of 066.
-- subscription_invoices.description    What a correction is for. The other kinds say it with their plan and dates.
BEGIN;

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS renewal_day smallint CHECK (renewal_day BETWEEN 29 AND 31);

ALTER TABLE public.subscription_payments
  ADD COLUMN IF NOT EXISTS previous_renewal_day smallint,
  ADD COLUMN IF NOT EXISTS previous_cancelled_at timestamptz;

ALTER TABLE public.subscription_extensions
  ADD COLUMN IF NOT EXISTS previous_renewal_day smallint;

ALTER TABLE public.subscription_invoices
  ADD COLUMN IF NOT EXISTS description text CHECK (char_length(description) <= 200);

COMMIT;
