-- 015_business_settings.sql
-- One settings row per restaurant (plan 14.1, section 9.3). Created now for phase 4 (separate bar,
-- combine window); the customer-ordering columns are here too so the later phases do not need
-- another change to this table. Everything defaults to today's behaviour: customer ordering off,
-- no separate bar.
--
-- EXPAND step (plan 14.9, D29): a new table plus a trigger, nothing existing changes. The previous
-- app version never reads it. Every existing business gets one default row here; a new business gets
-- one from the trigger. Code must still treat a missing row as "all defaults".
--
-- Safe to run again.

BEGIN;

CREATE TABLE IF NOT EXISTS public.business_settings (
  business_id uuid PRIMARY KEY REFERENCES public.business_information(id) ON DELETE CASCADE,
  customer_ordering_enabled boolean NOT NULL DEFAULT false,
  ordering_paused boolean NOT NULL DEFAULT false,
  table_start_mode text NOT NULL DEFAULT 'staff_accept'
    CHECK (table_start_mode IN ('staff_accept','location_auto','pay_first')),
  -- applies after the first order; the first order is always sent by the captain
  who_can_send text NOT NULL DEFAULT 'anyone' CHECK (who_can_send IN ('anyone','captain')),
  location_hint_enabled boolean NOT NULL DEFAULT false,
  location_lat numeric(9,6),
  location_lng numeric(9,6),
  location_accuracy_m integer,                           -- shown to the owner when the pin is set
  location_radius_m integer NOT NULL DEFAULT 150 CHECK (location_radius_m BETWEEN 30 AND 1000),
  unknown_location_policy text NOT NULL DEFAULT 'ask_owner'
    CHECK (unknown_location_policy IN ('ask_owner','block')),
  unknown_location_grace_minutes integer NOT NULL DEFAULT 0
    CHECK (unknown_location_grace_minutes BETWEEN 0 AND 30),
  request_expiry_minutes integer NOT NULL DEFAULT 5,
  -- customer undo after Send, the owner's Decline undo and staff undo (D34)
  undo_seconds integer NOT NULL DEFAULT 10 CHECK (undo_seconds BETWEEN 5 AND 15),
  draft_idle_minutes integer NOT NULL DEFAULT 30,        -- a draft with no activity ends
  draft_max_minutes integer NOT NULL DEFAULT 60,         -- a draft whose first order was never accepted ends
  session_idle_minutes integer NOT NULL DEFAULT 120,
  empty_session_minutes integer NOT NULL DEFAULT 10,     -- "empty" = no non-cancelled lines, in every mode
  empty_session_max_minutes integer NOT NULL DEFAULT 30,
  large_order_lines integer NOT NULL DEFAULT 15,
  large_order_quantity integer NOT NULL DEFAULT 60,
  large_order_value numeric NOT NULL DEFAULT 5000,
  separate_bar boolean NOT NULL DEFAULT false,
  batch_window_minutes integer NOT NULL DEFAULT 5,       -- 0 = off
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- 'pay_first' is reserved in the enum but cannot be chosen until a payment confirmation source exists (D20)
  CONSTRAINT pay_first_not_available CHECK (table_start_mode <> 'pay_first'),
  CONSTRAINT location_features_need_location CHECK (
    NOT customer_ordering_enabled
    OR NOT (table_start_mode = 'location_auto' OR location_hint_enabled)
    OR (location_lat IS NOT NULL AND location_lng IS NOT NULL))
);

-- Every existing business gets its default row.
INSERT INTO public.business_settings (business_id)
SELECT id FROM public.business_information
ON CONFLICT (business_id) DO NOTHING;

-- Every new business gets one too, whichever code path creates it.
CREATE OR REPLACE FUNCTION public.business_settings_default_row()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  INSERT INTO public.business_settings (business_id) VALUES (NEW.id)
  ON CONFLICT (business_id) DO NOTHING;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS business_settings_default_row ON public.business_information;
CREATE TRIGGER business_settings_default_row
  AFTER INSERT ON public.business_information
  FOR EACH ROW EXECUTE FUNCTION public.business_settings_default_row();

COMMIT;
