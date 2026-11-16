-- 016_menu_stations.sql
-- Which station prepares a dish (plan 9.4, 12, 14.1). Every category gets a station (kitchen unless
-- the owner says bar), and an item can override its category (an Irish coffee on a food category).
--
-- The effective station of a LINE is decided once, when the line is placed, and copied onto it like
-- the name and price snapshot (plan section 12): a later menu change never moves work that is already
-- in a queue. effective_station() is that rule; the order service calls it at every insert.
--
-- EXPAND step (plan 14.9, D29): new columns with defaults and one function. The previous app version
-- never reads them, and with separate_bar off (the default) every line keeps going to the kitchen.
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.menu_categories
  ADD COLUMN IF NOT EXISTS station text NOT NULL DEFAULT 'kitchen' CHECK (station IN ('kitchen','bar'));
ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS station text CHECK (station IN ('kitchen','bar'));   -- null = use the category

-- The station a line for this dish goes to, right now, for this restaurant:
--   separate bar off -> kitchen; else the item's override, else its category's station.
-- A dish that cannot be found (deleted, or another restaurant's) falls back to the kitchen, which
-- can make anything; a line must never be refused or lost over its station.
CREATE OR REPLACE FUNCTION public.effective_station(p_business_id uuid, p_menu_item_id uuid)
RETURNS text LANGUAGE sql STABLE AS $fn$
  SELECT CASE
    WHEN NOT coalesce(
      (SELECT s.separate_bar FROM public.business_settings s WHERE s.business_id = p_business_id),
      false)
      THEN 'kitchen'
    ELSE coalesce(
      (SELECT coalesce(mi.station, mc.station)
         FROM public.menu_items mi
         JOIN public.menu_categories mc ON mc.id = mi.category_id
        WHERE mi.id = p_menu_item_id AND mc.business_id = p_business_id),
      'kitchen')
  END
$fn$;

COMMIT;
