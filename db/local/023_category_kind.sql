-- 023_category_kind.sql
-- Whether a category is food or drinks, so the customer menu can show a Food / Drinks switch
-- (people usually choose their food first, then look at the drinks).
--
-- This is not the station (016): a cafe with no separate bar still makes tea in the kitchen, but
-- tea is still a drink. The owner sets it once per category; template beverage categories, bar
-- categories and categories with an obvious drink name start as 'drink', everything else 'food'.
--
-- EXPAND step (plan 14.9, D29): a new column with a default. The previous app version never reads
-- it. Safe to run again (the backfill only touches rows still on the default).

BEGIN;

ALTER TABLE public.menu_categories
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'food' CHECK (kind IN ('food','drink'));

UPDATE public.menu_categories
   SET kind = 'drink'
 WHERE kind = 'food'
   AND (
     template_id IN ('cold-beverages', 'hot-beverages', 'alcoholic-beverages')
     OR station = 'bar'
     OR name ~* '(beverage|drink|juice|shake|smoothie|lassi|soda|mocktail|cocktail|beer|wine|whisk(e)?y|spirit|liquor|coffee|\mtea\M)'
   );

COMMIT;
