-- 066_subscriptions.sql
-- Subscriptions with two plans, Basic and Premium (docs/plans/subscription-plans.md, section 12.2). EXPAND step: new tables,
-- two functions and one trigger. No existing table, column or constraint changes, so the previous app version runs unchanged
-- against this schema and never reads these. Nothing in the app reads them yet either (that is PR 2, behind a switch).
--
--   subscriptions             One row per restaurant: its plan, and the last day it has paid for. The state (active, grace,
--                             expired) is worked out from the dates each time (lib/plans/state.ts), never stored.
--   billing_settings          One row. go_live_on is the day new restaurants start getting a trial. Empty until then.
--   subscription_invoices     What was sold. Never deleted and never reused: unpaid, then paid or void.
--   subscription_payments     Money received for an invoice, with what the subscription looked like before it, so that a
--                             payment recorded by mistake can be reversed. A reversal is marked on the row, not a new row.
--   subscription_extensions   paid_until moved by hand, with the reason. A reversal is marked on the row in the same way.
--   invoice_counters          The last invoice number of each year.
--   billing_notices           The email queue (like invite_deliveries, 052).
--
-- NOTHING CHANGES FOR ANYONE. Every restaurant that exists, and every new one until go_live_on is reached, is Premium until
-- 2099-12-31: it never comes near a reminder, an invoice or an end date. The real dates are set on purpose, later (section 13).
--
-- People are kept as plain ids without a foreign key (issued_by, recorded_by...), as business_days keeps closed_by: a removed
-- account must not change a money record, and an empty issued_by already means "the daily job". Safe to run again.

BEGIN;

-- Today, as billing sees it: the date in Bhutan, where the day starts at 04:00 and not at midnight, so a restaurant serving
-- past midnight is never cut off in the middle of service. billingToday() in lib/plans/state.ts must give the same answer; a
-- database test compares the two.
CREATE OR REPLACE FUNCTION public.billing_today(moment timestamptz DEFAULT now()) RETURNS date
LANGUAGE sql STABLE AS $$
  SELECT ((moment - interval '4 hours') AT TIME ZONE 'Asia/Thimphu')::date
$$;

CREATE TABLE IF NOT EXISTS public.subscriptions (
  business_id        uuid PRIMARY KEY REFERENCES public.business_information(id) ON DELETE CASCADE,
  plan               text NOT NULL CHECK (plan IN ('basic', 'premium')),
  period             text NOT NULL CHECK (period IN ('monthly', 'yearly')),
  paid_until         date NOT NULL,                      -- the last billing day paid for, or the last day of the trial
  trial_ends_on      date,                               -- empty when there was no trial
  grace_days         integer NOT NULL DEFAULT 7 CHECK (grace_days >= 0),
  -- The owner's choice for the next renewal. pending_from is the first day of the renewal that carries it, set when that
  -- renewal is PAID, and empty until then. Each of the two counts on its own; pending_from never stands alone.
  pending_plan       text CHECK (pending_plan IN ('basic', 'premium')),
  pending_period     text CHECK (pending_period IN ('monthly', 'yearly')),
  pending_from       date,
  cancelled_at       timestamptz,
  basic_since        timestamptz,                        -- when the switch to Basic happened: starts the days to settle open bills
  expiry_handled_for date,                               -- the paid_until whose expiry the daily job has already dealt with
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT subscriptions_pending_from_check
    CHECK (pending_from IS NULL OR pending_plan IS NOT NULL OR pending_period IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS public.billing_settings (
  only_row   boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  go_live_on date
);
INSERT INTO public.billing_settings (only_row) VALUES (true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.subscription_invoices (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number            text NOT NULL UNIQUE CHECK (number ~ '^TZS-[0-9]{4}-[0-9]{4,}$'),
  business_id       uuid NOT NULL REFERENCES public.business_information(id),   -- no cascade: invoices are never deleted
  kind              text NOT NULL CHECK (kind IN ('trial_end', 'renewal', 'upgrade', 'correction')),
  plan              text NOT NULL CHECK (plan IN ('basic', 'premium')),
  period            text NOT NULL CHECK (period IN ('monthly', 'yearly')),
  covers_from       date NOT NULL,
  covers_to         date NOT NULL,
  -- true: carries on from the old period. false: starts a new one on the day it is paid (coming back after a long gap).
  continues_period  boolean NOT NULL,
  -- subscriptions.paid_until when this was priced. A payment is refused when the two no longer match (section 6.5).
  priced_paid_until date NOT NULL,
  amount            numeric(10,2) NOT NULL CHECK (amount >= 0),
  credit            numeric(10,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  gst_rate          numeric(5,2) NOT NULL DEFAULT 0 CHECK (gst_rate >= 0),
  gst_amount        numeric(10,2) NOT NULL DEFAULT 0 CHECK (gst_amount >= 0),
  total             numeric(10,2) NOT NULL,
  issued_at         timestamptz NOT NULL DEFAULT now(),
  due_on            date NOT NULL,
  issued_by         uuid,                                -- empty: the daily job
  status            text NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'void')),
  void_reason       text,
  voided_by         uuid,
  voided_at         timestamptz,
  CONSTRAINT subscription_invoices_covers_check CHECK (covers_to >= covers_from),
  CONSTRAINT subscription_invoices_total_check CHECK (total = amount - credit + gst_amount),
  -- An invoice for nothing never opens anything. Only a correction may be 0, to put a free change on record.
  CONSTRAINT subscription_invoices_free_check CHECK (total > 0 OR (kind = 'correction' AND total = 0)),
  CONSTRAINT subscription_invoices_void_check CHECK (
    CASE WHEN status = 'void' THEN voided_at IS NOT NULL AND COALESCE(btrim(void_reason), '') <> ''
         ELSE voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL END
  )
);
-- At most one renewal waiting to be paid per restaurant (the first one after a trial counts as a renewal).
CREATE UNIQUE INDEX IF NOT EXISTS subscription_invoices_one_open_renewal
  ON public.subscription_invoices (business_id) WHERE kind IN ('trial_end', 'renewal') AND status = 'unpaid';
CREATE INDEX IF NOT EXISTS subscription_invoices_business_idx ON public.subscription_invoices (business_id, issued_at DESC);

CREATE TABLE IF NOT EXISTS public.subscription_payments (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id              uuid NOT NULL REFERENCES public.subscription_invoices(id),
  paid_on                 date NOT NULL,
  method                  text NOT NULL CHECK (method IN ('Cash','BDBL ePay','BNB MyPay','BNB mPay','DK Bank','DrukPay','eTeeru','goBOB','mBOB','tPay','Bank transfer')),
  journal_number          text,
  amount                  numeric(10,2) NOT NULL CHECK (amount > 0),
  note                    text,
  -- What a reversal puts back.
  previous_paid_until     date NOT NULL,
  previous_plan           text NOT NULL CHECK (previous_plan IN ('basic', 'premium')),
  previous_period         text NOT NULL CHECK (previous_period IN ('monthly', 'yearly')),
  previous_pending_plan   text CHECK (previous_pending_plan IN ('basic', 'premium')),
  previous_pending_period text CHECK (previous_pending_period IN ('monthly', 'yearly')),
  previous_pending_from   date,
  -- Set by an upgrade payment, which replaces the open renewal with one for the new plan. A reversal undoes both.
  voided_invoice_id       uuid REFERENCES public.subscription_invoices(id),
  reissued_invoice_id     uuid REFERENCES public.subscription_invoices(id),
  recorded_by             uuid NOT NULL,
  recorded_at             timestamptz NOT NULL DEFAULT now(),
  reversed_at             timestamptz,
  reversed_by             uuid,
  reversal_reason         text,
  CONSTRAINT subscription_payments_journal_check CHECK (method = 'Cash' OR COALESCE(btrim(journal_number), '') <> ''),
  CONSTRAINT subscription_payments_reversal_check CHECK (
    CASE WHEN reversed_at IS NOT NULL THEN reversed_by IS NOT NULL AND COALESCE(btrim(reversal_reason), '') <> ''
         ELSE reversed_by IS NULL AND reversal_reason IS NULL END
  )
);
-- One live payment per invoice. Once reversed, the invoice can be paid again.
CREATE UNIQUE INDEX IF NOT EXISTS subscription_payments_one_live
  ON public.subscription_payments (invoice_id) WHERE reversed_at IS NULL;

CREATE TABLE IF NOT EXISTS public.subscription_extensions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES public.business_information(id) ON DELETE CASCADE,
  -- Usually days given. Negative when a 2099 row gets its real date (the two live restaurants, section 13).
  days                integer NOT NULL CHECK (days <> 0),
  reason              text NOT NULL CHECK (btrim(reason) <> ''),
  previous_paid_until date NOT NULL,                     -- what a reversal puts back
  extended_by         uuid NOT NULL,
  extended_at         timestamptz NOT NULL DEFAULT now(),
  reversed_at         timestamptz,
  reversed_by         uuid,
  reversal_reason     text,
  CONSTRAINT subscription_extensions_reversal_check CHECK (
    CASE WHEN reversed_at IS NOT NULL THEN reversed_by IS NOT NULL AND COALESCE(btrim(reversal_reason), '') <> ''
         ELSE reversed_by IS NULL AND reversal_reason IS NULL END
  )
);
CREATE INDEX IF NOT EXISTS subscription_extensions_business_idx ON public.subscription_extensions (business_id, extended_at DESC);

-- Locked FOR UPDATE while an invoice is numbered, in the same transaction, so a failure gives the number back.
CREATE TABLE IF NOT EXISTS public.invoice_counters (
  year        integer PRIMARY KEY CHECK (year BETWEEN 2020 AND 9999),
  last_number integer NOT NULL DEFAULT 0 CHECK (last_number >= 0)
);

CREATE TABLE IF NOT EXISTS public.billing_notices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES public.business_information(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('trial_started', 'due_soon', 'plan_ended', 'access_stopped', 'cancelled',
                                                'change_requested', 'invoice_issued', 'payment_received')),
  -- What the notice is about: a period, an invoice or a payment, never two of them. An upgrade payment does not move
  -- paid_until, so a payment's notice that also carried the period would be taken for one already sent.
  for_paid_until  date,
  invoice_id      uuid REFERENCES public.subscription_invoices(id) ON DELETE CASCADE,
  payment_id      uuid REFERENCES public.subscription_payments(id) ON DELETE CASCADE,
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until     timestamptz,
  sent_at         timestamptz,
  dropped_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_notices_subject_check CHECK (
    CASE kind WHEN 'invoice_issued'   THEN invoice_id IS NOT NULL AND payment_id IS NULL AND for_paid_until IS NULL
              WHEN 'payment_received' THEN payment_id IS NOT NULL AND invoice_id IS NULL AND for_paid_until IS NULL
              ELSE for_paid_until IS NOT NULL AND invoice_id IS NULL AND payment_id IS NULL END
  )
);
-- One of each reminder per period, one notice per invoice and one per payment. Every insert is ON CONFLICT DO NOTHING.
-- 'cancelled' and 'change_requested' are not reminders: an owner may cancel, undo it and cancel again in one period.
CREATE UNIQUE INDEX IF NOT EXISTS billing_notices_period_key
  ON public.billing_notices (business_id, kind, for_paid_until)
  WHERE kind IN ('trial_started', 'due_soon', 'plan_ended', 'access_stopped');
CREATE UNIQUE INDEX IF NOT EXISTS billing_notices_invoice_key ON public.billing_notices (kind, invoice_id);
CREATE UNIQUE INDEX IF NOT EXISTS billing_notices_payment_key ON public.billing_notices (kind, payment_id);
CREATE INDEX IF NOT EXISTS billing_notices_due_idx
  ON public.billing_notices (next_attempt_at) WHERE sent_at IS NULL AND dropped_at IS NULL;

-- Every new restaurant gets its subscription here and not in the app: setting up a business is several separate steps there,
-- and one that failed half way would leave a restaurant without a subscription. Premium either way; a 2-month trial only once
-- the go-live day has come.
CREATE OR REPLACE FUNCTION public.business_subscription_start() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  go_live   date := (SELECT go_live_on FROM public.billing_settings);
  today     date := public.billing_today();
  trial_end date;
BEGIN
  IF go_live IS NOT NULL AND today >= go_live THEN
    trial_end := (today + interval '2 months' - interval '1 day')::date;
  END IF;
  INSERT INTO public.subscriptions (business_id, plan, period, paid_until, trial_ends_on)
  VALUES (NEW.id, 'premium', 'monthly', COALESCE(trial_end, DATE '2099-12-31'), trial_end)
  ON CONFLICT (business_id) DO NOTHING;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS business_subscription_start ON public.business_information;
CREATE TRIGGER business_subscription_start
  AFTER INSERT ON public.business_information
  FOR EACH ROW EXECUTE FUNCTION public.business_subscription_start();

-- The restaurants that exist now. After the trigger, so that one created in between is not missed.
INSERT INTO public.subscriptions (business_id, plan, period, paid_until)
SELECT id, 'premium', 'monthly', DATE '2099-12-31' FROM public.business_information
ON CONFLICT (business_id) DO NOTHING;

COMMIT;
