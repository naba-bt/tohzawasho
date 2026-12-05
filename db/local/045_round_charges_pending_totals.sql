-- 045_round_charges_pending_totals.sql
-- Billing 3/5 (issue #157, part of #151): GST and service charge are each rounded half-up to 2 decimals on the subtotal,
-- then added, on every new bill. Until now the stored total was subtotal + subtotal * gst / 100 + subtotal * service / 100
-- with no rounding of the charges (Nu. 100.15 at 5% and 10% was stored as 115.1725 while the receipt showed 115.18).
--
-- This recalculates the stored total of PENDING orders only, so an order opened before the release shows and charges the
-- same figure as one opened after it. Paid and written-off orders are never rewritten: their total is what the owner saw
-- and what the payment or write-off recorded. The rule is also applied lazily under the order lock (lib/orders/service.ts,
-- reconcileOrderForChange) because the previous app version can write an old-style total during a deploy overlap or after
-- a rollback.
--
-- DATA ONLY, no schema change; safe for the previous app version (it reads orders.total and gets a total that is at most
-- Nu. 0.01 different). Safe to run again: it only touches rows whose total differs from the rule. The UPDATE takes each
-- row's lock, so it waits for an order being changed and an order being paid waits for it.

UPDATE public.orders o
   SET total = o.subtotal
               + round(o.subtotal * o.gst_rate / 100, 2)
               + round(o.subtotal * o.service_charge_rate / 100, 2)
 WHERE o.payment_status = 'pending'
   AND o.total IS DISTINCT FROM (o.subtotal
               + round(o.subtotal * o.gst_rate / 100, 2)
               + round(o.subtotal * o.service_charge_rate / 100, 2));
