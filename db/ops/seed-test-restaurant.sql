-- db/ops/seed-test-restaurant.sql
-- Fills the TEST restaurant on the live server with a small menu and four tables, so every new feature can be
-- tried on something real after each deploy (docs/test-restaurant.md). It is an operations script, NOT a
-- migration: it lives outside db/local, which deploy.sh applies to every database on every deploy.
--
-- It will only touch a restaurant whose owner exists, is approved, and whose business name starts with TEST.
-- Anything else is refused before a single row is written, so a typo in the email can never put a demo menu
-- into a real restaurant. Safe to run again: it adds only what is missing and changes nothing that exists,
-- except that it turns the separate bar ON (so the kitchen AND the bar screens have something to show).
--
-- Run it from your Mac, against the server's database container (nothing is copied to the server):
--   ssh <server> docker exec -i tohzawasho-db psql -U <db user> -d <db name> -v ON_ERROR_STOP=1 \
--       -v owner_email='<the test owner login email>' < db/ops/seed-test-restaurant.sql
-- The tables' QR links are printed at the end (NOTICE lines): open them on the customer phone.

SELECT set_config('seed.owner_email', :'owner_email', false);

DO $$
DECLARE
  owner_login text := current_setting('seed.owner_email');
  owner_id uuid;
  biz uuid;
  cat_mains uuid;
  cat_drinks uuid;
  item uuid;
  t record;
  entry record;
BEGIN
  SELECT u.id INTO owner_id FROM public.users u WHERE lower(u.email) = lower(owner_login);
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'No user with the email %. Nothing was changed.', owner_login;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.user_profiles p
     WHERE p.id = owner_id AND p.role = 'restaurant-owner' AND p.status = 'approved'
       AND p.business_name ILIKE 'test%'
  ) THEN
    RAISE EXCEPTION 'Refused: % is not an approved restaurant owner whose business name starts with TEST. Nothing was changed.', owner_login;
  END IF;

  SELECT b.id INTO biz FROM public.business_information b WHERE b.user_id = owner_id;
  IF biz IS NULL THEN
    RAISE EXCEPTION 'Sign in once as % and finish the information setup first. Nothing was changed.', owner_login;
  END IF;

  -- Settings: a row, with the separate bar on. Everything else (customer ordering, batching, the undo time)
  -- stays as the owner chose it, because switching them is part of what the tests exercise.
  INSERT INTO public.business_settings (business_id, separate_bar) VALUES (biz, true)
  ON CONFLICT (business_id) DO UPDATE SET separate_bar = true, updated_at = now();

  -- Two categories: food for the kitchen, drinks for the bar.
  SELECT id INTO cat_mains FROM public.menu_categories WHERE business_id = biz AND name = 'Mains';
  IF cat_mains IS NULL THEN
    INSERT INTO public.menu_categories (business_id, name, station, display_order) VALUES (biz, 'Mains', 'kitchen', 1) RETURNING id INTO cat_mains;
  END IF;
  SELECT id INTO cat_drinks FROM public.menu_categories WHERE business_id = biz AND name = 'Drinks';
  IF cat_drinks IS NULL THEN
    INSERT INTO public.menu_categories (business_id, name, station, display_order) VALUES (biz, 'Drinks', 'bar', 2) RETURNING id INTO cat_drinks;
  END IF;

  -- Dishes with their sizes. A dish that already exists in its category is left alone, sizes included.
  FOR entry IN
    SELECT * FROM (VALUES
      (1, 'Mains',  'Pork Momo',  'Steamed dumplings', true,  'Regular', 150, 1),
      (1, 'Mains',  'Pork Momo',  'Steamed dumplings', true,  'Large',   250, 2),
      (2, 'Mains',  'Ema Datshi', 'Chili and cheese',  false, 'Regular', 200, 1),
      (3, 'Mains',  'Suja',       'Butter tea',        false, 'Regular',  60, 1),
      (1, 'Drinks', 'Red Panda',  'Local beer',        false, 'Regular', 120, 1),
      (2, 'Drinks', 'Ara',        'Local spirit',      false, 'Regular',  90, 1)
    ) AS v(item_order, category, item_name, item_description, multiple_sizes, size_name, price, size_order)
  LOOP
    SELECT mi.id INTO item FROM public.menu_items mi
     WHERE mi.category_id = CASE entry.category WHEN 'Mains' THEN cat_mains ELSE cat_drinks END AND mi.name = entry.item_name;
    IF item IS NULL THEN
      INSERT INTO public.menu_items (category_id, name, description, is_available, has_multiple_sizes, display_order)
      VALUES (CASE entry.category WHEN 'Mains' THEN cat_mains ELSE cat_drinks END, entry.item_name, entry.item_description, true,
              entry.multiple_sizes, entry.item_order)
      RETURNING id INTO item;
      -- sizes only for a dish this run just created
      INSERT INTO public.menu_item_sizes (item_id, size_name, price, display_order)
      SELECT item, v.size_name, v.price, v.size_order
        FROM (VALUES
          ('Pork Momo', 'Regular', 150, 1), ('Pork Momo', 'Large', 250, 2), ('Ema Datshi', 'Regular', 200, 1),
          ('Suja', 'Regular', 60, 1), ('Red Panda', 'Regular', 120, 1), ('Ara', 'Regular', 90, 1)
        ) AS v(item_name, size_name, price, size_order)
       WHERE v.item_name = entry.item_name;
    END IF;
  END LOOP;

  -- Four tables.
  FOR t IN SELECT unnest(ARRAY['T1', 'T2', 'T3', 'T4']) AS number LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.restaurant_tables rt WHERE rt.business_id = biz AND rt.table_number = t.number AND rt.archived_at IS NULL
    ) THEN
      INSERT INTO public.restaurant_tables (business_id, table_number) VALUES (biz, t.number);
    END IF;
  END LOOP;

  FOR t IN
    SELECT rt.table_number, rt.public_token FROM public.restaurant_tables rt
     WHERE rt.business_id = biz AND rt.archived_at IS NULL AND rt.is_active AND NOT rt.is_test
     ORDER BY rt.table_number
  LOOP
    RAISE NOTICE 'Table %: /t/%', t.table_number, t.public_token;
  END LOOP;
END
$$;
