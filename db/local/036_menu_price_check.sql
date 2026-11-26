-- 036_menu_price_check.sql
-- A dish size can never cost less than nothing. The menu actions and the add-dish form already check this;
-- the database now refuses it too, as a last line of defence. NOT VALID applies the rule to every new and
-- changed row without re-reading the old ones, so it cannot fail on data that is already there. Safe to run again.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'menu_item_sizes_price_check') THEN
    ALTER TABLE public.menu_item_sizes
      ADD CONSTRAINT menu_item_sizes_price_check CHECK (price >= 0) NOT VALID;
  END IF;
END
$$;
