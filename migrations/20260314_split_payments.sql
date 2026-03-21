-- Split payment migration (JSON approach)
-- Stores multiple participants in payments.participants_json

-- 1) Extend payments table
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS payment_mode text,
  ADD COLUMN IF NOT EXISTS split_strategy text,
  ADD COLUMN IF NOT EXISTS total_amount numeric,
  ADD COLUMN IF NOT EXISTS participant_count integer,
  ADD COLUMN IF NOT EXISTS participants_json jsonb;

UPDATE public.payments p
SET total_amount = o.total
FROM public.orders o
WHERE p.order_id = o.id
  AND p.total_amount IS NULL;

UPDATE public.payments
SET payment_mode = 'pay_all'
WHERE payment_mode IS NULL;

UPDATE public.payments
SET split_strategy = 'none'
WHERE split_strategy IS NULL;

UPDATE public.payments
SET participant_count = 1
WHERE participant_count IS NULL;

UPDATE public.payments
SET participants_json = '[]'::jsonb
WHERE participants_json IS NULL;

ALTER TABLE public.payments
  ALTER COLUMN payment_mode SET DEFAULT 'pay_all',
  ALTER COLUMN split_strategy SET DEFAULT 'none',
  ALTER COLUMN participant_count SET DEFAULT 1,
  ALTER COLUMN participants_json SET DEFAULT '[]'::jsonb;

ALTER TABLE public.payments
  ALTER COLUMN payment_mode SET NOT NULL,
  ALTER COLUMN split_strategy SET NOT NULL,
  ALTER COLUMN total_amount SET NOT NULL,
  ALTER COLUMN participant_count SET NOT NULL,
  ALTER COLUMN participants_json SET NOT NULL;

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_payment_mode_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_payment_mode_check
  CHECK (payment_mode = ANY (ARRAY['pay_all'::text, 'split_bill'::text]));

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_split_strategy_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_split_strategy_check
  CHECK (split_strategy = ANY (ARRAY['none'::text, 'equal'::text, 'by_item'::text, 'percentage'::text]));

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_participant_count_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_participant_count_check
  CHECK (participant_count > 0);

ALTER TABLE public.payments
  ALTER COLUMN phone_number DROP NOT NULL,
  ALTER COLUMN bank_name DROP NOT NULL;

-- 2) Backfill participants_json from existing single-payment data
UPDATE public.payments p
SET participants_json = jsonb_build_array(
  jsonb_build_object(
    'participant_id', concat('legacy-', p.id::text, '-1'),
    'person_index', 1,
    'phone_number', COALESCE(p.phone_number, ''),
    'journal_number', p.journal_number,
    'bank_name', COALESCE(p.bank_name, 'Cash'),
    'amount', p.total_amount,
    'percentage', NULL,
    'selected_items', '[]'::jsonb
  )
)
WHERE jsonb_array_length(COALESCE(p.participants_json, '[]'::jsonb)) = 0;

-- 3) If relational split tables exist from previous attempts, migrate them into JSON
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'payment_participants'
  ) THEN
    UPDATE public.payments p
    SET participants_json = COALESCE(x.participants_json, p.participants_json)
    FROM (
      SELECT
        pp.payment_id,
        jsonb_agg(
          jsonb_build_object(
            'participant_id', pp.id::text,
            'person_index', pp.person_index,
            'phone_number', pp.phone_number,
            'journal_number', pp.journal_number,
            'bank_name', pp.bank_name,
            'amount', pp.amount,
            'percentage', pp.percentage,
            'selected_items', '[]'::jsonb
          )
          ORDER BY pp.person_index
        ) AS participants_json
      FROM public.payment_participants pp
      GROUP BY pp.payment_id
    ) x
    WHERE p.id = x.payment_id;

    UPDATE public.payments p
    SET participant_count = GREATEST(1, jsonb_array_length(COALESCE(p.participants_json, '[]'::jsonb)))
    WHERE TRUE;

    DROP TABLE IF EXISTS public.payment_item_allocations;
    DROP TABLE IF EXISTS public.payment_participants;
  END IF;
END $$;
