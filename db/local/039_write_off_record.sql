-- 039_write_off_record.sql
-- A write-off keeps what it threw away, on the bill itself (docs/plans/next-party-and-write-offs.md, 3.6 and 4.1; PR 2).
--
-- EXPAND step: three nullable columns, an index and a backfill. The previous app version never reads them, and keeps
-- writing write-offs without them; the readers treat a missing amount as the bill's total for a person's write-off
-- ('owner', 'new_party') and as Nu. 0 for an empty bill cleared by the system ('empty'). Nothing changes the meaning of
-- write_off_reason.
--
--   orders.written_off_amount   the bill's total at the moment it was written off (a reset cancels the dishes first,
--                               so the bill itself ends at Nu. 0: this is the only place the amount is kept)
--   orders.write_off_note       the owner's reason, 3 to 200 characters (the dialog requires it)
--   orders.write_off_dishes     portions on the bill by where they were: {waiting, preparing, ready, served}
--
-- The Transactions page lists a write-off by written_off_at, newest first, per restaurant.

BEGIN;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS written_off_amount numeric(12,2),
  ADD COLUMN IF NOT EXISTS write_off_note text,
  ADD COLUMN IF NOT EXISTS write_off_dishes jsonb;

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_write_off_note_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_write_off_note_check
  CHECK (write_off_note IS NULL OR char_length(write_off_note) BETWEEN 3 AND 200);

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_written_off_amount_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_written_off_amount_check
  CHECK (written_off_amount IS NULL OR written_off_amount >= 0);

CREATE INDEX IF NOT EXISTS orders_written_off_idx
  ON public.orders (business_id, written_off_at DESC)
  WHERE payment_status = 'written_off';

-- Backfill. Each step only fills rows that have no amount yet, so running it again changes nothing.

-- A person's write-off of a bill that kept its dishes: the amount is the bill's total.
UPDATE public.orders
   SET written_off_amount = total
 WHERE payment_status = 'written_off'
   AND write_off_reason IN ('owner', 'new_party')
   AND written_off_amount IS NULL;

-- The owner's "Cancel and write off unpaid bill" (the reset) cancelled the dishes and left the bill at Nu. 0 as
-- 'empty'; what it threw away was kept only in the event log ("table_reset": amount, note and dishes). The newest
-- such event for the bill wins.
UPDATE public.orders o
   SET written_off_amount = greatest(0, round((e.detail->>'amount')::numeric, 2)),
       write_off_note = CASE
         WHEN char_length(btrim(e.detail->>'note')) BETWEEN 3 AND 200 THEN btrim(e.detail->>'note')
       END,
       write_off_dishes = CASE WHEN jsonb_typeof(e.detail->'dishes') = 'object' THEN e.detail->'dishes' END
  FROM (
    SELECT DISTINCT ON (detail->>'orderId') business_id, detail
      FROM public.table_session_events
     WHERE kind = 'table_reset'
       AND detail->>'orderId' IS NOT NULL
       AND jsonb_typeof(detail->'amount') = 'number'
     ORDER BY detail->>'orderId', created_at DESC
  ) e
 WHERE o.id::text = e.detail->>'orderId'
   AND o.business_id = e.business_id
   AND o.payment_status = 'written_off'
   AND o.write_off_reason = 'empty'
   AND o.written_off_amount IS NULL;

-- Every other empty bill was cleared by the system at Nu. 0.
UPDATE public.orders
   SET written_off_amount = 0
 WHERE payment_status = 'written_off'
   AND write_off_reason = 'empty'
   AND written_off_amount IS NULL;

COMMIT;
