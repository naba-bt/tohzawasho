-- 023_category_kind.sql
-- Whether a category is food or drinks, so the customer menu can show a Food / Drinks switch
-- (people usually choose their food first, then look at the drinks).
--
-- This is not the station (016): a cafe with no separate bar still makes tea in the kitchen, but
-- tea is still a drink. The owner sets it once per category; template beverage categories, bar
-- categories and categories with an obvious drink name start as 'drink', everything else 'food'.
--
-- EXPAND step (plan 14.9, D29): a new column with a default. The previous app version never reads
-- it. Safe to run again: the guess runs only in the run that adds the column, so a later run never
-- undoes a category the owner has set by hand.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'menu_categories' AND column_name = 'kind'
  ) THEN
    ALTER TABLE public.menu_categories
      ADD COLUMN kind text NOT NULL DEFAULT 'food' CHECK (kind IN ('food', 'drink'));

    -- Whole words only, so "Swine" or "Spirited" never count as drinks; plurals and local drinks
    -- (chai, ara) do. A name about snacks, bites or food stays food ("Tea Time Snacks").
    UPDATE public.menu_categories
       SET kind = 'drink'
     WHERE template_id IN ('cold-beverages', 'hot-beverages', 'alcoholic-beverages')
        OR station = 'bar'
        OR (
          name ~* '\m(beverages?|drinks?|juices?|(milk)?shakes?|smoothies?|lassis?|sodas?|mocktails?|cocktails?|beers?|wines?|whiske?y|whiskies|spirits|liquors?|coffees?|teas?|chai|ara)\M'
          AND name !~* '\m(snacks?|bites?|foods?)\M'
        );
  END IF;
END $$;

COMMIT;
