-- DEV-ONLY seed data for tohzawasho_dev. Never run against production.
-- Run:  psql -d tohzawasho_dev -f db/local/002_seed.sql   (safe to re-run: it wipes the tables first)
--
-- Dev login password for every seeded user: Password123!
-- Logins:
--   super-admin      admin@tohzawasho.test
--   owner (approved) owner@tohzawasho.test
--   waiter           waiter1@tzs.internal   (username: waiter1)
--   kitchen          kitchen1@tzs.internal  (username: kitchen1)
--   owner (pending)  pending@tohzawasho.test  -> cannot log in until approved

CREATE EXTENSION IF NOT EXISTS pgcrypto; -- dev only: lets SQL create bcrypt hashes

BEGIN;

-- This file wipes every table. Refuse to run anywhere that does not look like a dev database.
DO $$
BEGIN
  IF current_database() !~* '(dev|test|rehearsal|scratch)' THEN
    RAISE EXCEPTION '002_seed.sql wipes all data and only runs on a dev/test/rehearsal/scratch database, not "%"', current_database();
  END IF;
END
$$;

TRUNCATE public.payments, public.orders, public.restaurant_tables, public.menu_item_sizes,
         public.menu_items, public.menu_categories, public.menu_setup_status,
         public.business_hours, public.password_reset_tokens, public.signup_requests,
         public.business_information, public.user_profiles, public.users CASCADE;

-- users (bcrypt, same format Supabase uses, so existing hashes will verify the same way)
INSERT INTO public.users (id, email, password_hash) VALUES
  ('11111111-0000-0000-0000-000000000001', 'admin@tohzawasho.test',   crypt('Password123!', gen_salt('bf', 10))),
  ('11111111-0000-0000-0000-000000000002', 'owner@tohzawasho.test',   crypt('Password123!', gen_salt('bf', 10))),
  ('11111111-0000-0000-0000-000000000003', 'waiter1@tzs.internal',    crypt('Password123!', gen_salt('bf', 10))),
  ('11111111-0000-0000-0000-000000000004', 'kitchen1@tzs.internal',   crypt('Password123!', gen_salt('bf', 10))),
  ('11111111-0000-0000-0000-000000000005', 'pending@tohzawasho.test', crypt('Password123!', gen_salt('bf', 10))),
  ('11111111-0000-0000-0000-000000000006', 'padmin@tohzawasho.test',  crypt('Password123!', gen_salt('bf', 10))),
  ('11111111-0000-0000-0000-000000000007', 'radmin@tohzawasho.test',  crypt('Password123!', gen_salt('bf', 10)));

-- Order: platform and owner profiles first, then the business, then everyone who works for it with
-- employer_business_id already set (the planned scope check on user_profiles will require that).
INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, username) VALUES
  ('11111111-0000-0000-0000-000000000001', 'Tohzawasho Admin', '17000001', 'super-admin',      'approved', false, NULL),
  ('11111111-0000-0000-0000-000000000002', 'Druk Cafe',        '17000002', 'restaurant-owner', 'approved', false, NULL),
  ('11111111-0000-0000-0000-000000000005', 'Pending Bistro',   '17000005', 'restaurant-owner', 'pending',  true,  NULL),
  ('11111111-0000-0000-0000-000000000006', 'Platform Admin',   '17000006', 'platform-admin',   'approved', false, NULL);

INSERT INTO public.business_information (id, user_id, business_type, location, description, gst_rate, service_charge_rate) VALUES
  ('22222222-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002',
   'cafe', 'Thimphu', 'Local dev seed business', 5, 10);

INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, username, employer_business_id) VALUES
  ('11111111-0000-0000-0000-000000000003', 'waiter1',  '17000003', 'waiter',  'approved', false, 'waiter1',  '22222222-0000-0000-0000-000000000001'),
  ('11111111-0000-0000-0000-000000000004', 'kitchen1', '17000004', 'kitchen', 'approved', false, 'kitchen1', '22222222-0000-0000-0000-000000000001'),
  ('11111111-0000-0000-0000-000000000007', 'Druk Cafe', '17000007', 'restaurant-admin', 'approved', false, NULL, '22222222-0000-0000-0000-000000000001');

INSERT INTO public.signup_requests (user_id, business_name, email, phone_number, status) VALUES
  ('11111111-0000-0000-0000-000000000005', 'Pending Bistro', 'pending@tohzawasho.test', '17000005', 'pending');

INSERT INTO public.business_hours (business_id, day_of_week, opening_time, closing_time, is_closed)
SELECT '22222222-0000-0000-0000-000000000001', d, '09:00', '21:00', (d = 'sunday')
FROM unnest(ARRAY['monday','tuesday','wednesday','thursday','friday','saturday','sunday']) AS d;

-- menu
INSERT INTO public.menu_categories (id, business_id, name, display_order) VALUES
  ('33333333-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000001', 'Mains',  1),
  ('33333333-0000-0000-0000-000000000002', '22222222-0000-0000-0000-000000000001', 'Drinks', 2);

INSERT INTO public.menu_items (id, category_id, name, description, is_vegetarian, display_order, has_multiple_sizes) VALUES
  ('44444444-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001', 'Pork Momo',  'Steamed dumplings',  false, 1, true),
  ('44444444-0000-0000-0000-000000000002', '33333333-0000-0000-0000-000000000001', 'Ema Datshi', 'Chili and cheese',   true,  2, false),
  ('44444444-0000-0000-0000-000000000003', '33333333-0000-0000-0000-000000000002', 'Suja',       'Butter tea',         true,  1, false);

INSERT INTO public.menu_item_sizes (id, item_id, size_name, price, display_order) VALUES
  ('55555555-0000-0000-0000-000000000001', '44444444-0000-0000-0000-000000000001', 'Regular', 150, 1),
  ('55555555-0000-0000-0000-000000000002', '44444444-0000-0000-0000-000000000001', 'Large',   250, 2),
  ('55555555-0000-0000-0000-000000000003', '44444444-0000-0000-0000-000000000002', 'Regular', 200, 1),
  ('55555555-0000-0000-0000-000000000004', '44444444-0000-0000-0000-000000000003', 'Regular',  80, 1);

INSERT INTO public.menu_setup_status (business_id, is_setup_complete, setup_completed_at, total_categories, total_items)
VALUES ('22222222-0000-0000-0000-000000000001', true, now(), 2, 3);

-- tables. Fixed tokens so QR links are predictable in dev: /t/devtoken0001 ...
INSERT INTO public.restaurant_tables (id, business_id, table_number, public_token) VALUES
  ('66666666-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000001', 'T1', 'devtoken0001'),
  ('66666666-0000-0000-0000-000000000002', '22222222-0000-0000-0000-000000000001', 'T2', 'devtoken0002'),
  ('66666666-0000-0000-0000-000000000003', '22222222-0000-0000-0000-000000000001', 'T3', 'devtoken0003');

-- orders: T1 has a pending order, T2 has a completed + paid one, T3 is free
INSERT INTO public.orders (id, business_id, table_id, items, subtotal, gst_rate, service_charge_rate, total, payment_status) VALUES
  ('77777777-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000001', '66666666-0000-0000-0000-000000000001',
   '[{"line_id":"aaaaaaaa-0000-0000-0000-000000000001","menu_item_id":"44444444-0000-0000-0000-000000000001","size_id":"55555555-0000-0000-0000-000000000001","item_name":"Pork Momo","size_name":"Regular","unit_price":150,"quantity":2,"subtotal":300,"status":"preparing"},
     {"line_id":"aaaaaaaa-0000-0000-0000-000000000002","menu_item_id":"44444444-0000-0000-0000-000000000003","size_id":"55555555-0000-0000-0000-000000000004","item_name":"Suja","size_name":"Regular","unit_price":80,"quantity":1,"subtotal":80,"status":"pending"}]'::jsonb,
   380, 5, 10, 437, 'pending'),
  ('77777777-0000-0000-0000-000000000002', '22222222-0000-0000-0000-000000000001', '66666666-0000-0000-0000-000000000002',
   '[{"line_id":"aaaaaaaa-0000-0000-0000-000000000003","menu_item_id":"44444444-0000-0000-0000-000000000002","size_id":"55555555-0000-0000-0000-000000000003","item_name":"Ema Datshi","size_name":"Regular","unit_price":200,"quantity":1,"subtotal":200,"status":"served"}]'::jsonb,
   200, 5, 10, 230, 'completed');

INSERT INTO public.payments (order_id, business_id, bank_name, journal_number, total_amount) VALUES
  ('77777777-0000-0000-0000-000000000002', '22222222-0000-0000-0000-000000000001', 'mBOB', 'DEV-0001', 230);

-- Order lines are rows (migration 013). The orders above carry their lines as JSON, so convert them. On a
-- database that has not had 013 yet the function does not exist and 013 itself does the conversion.
DO $$
BEGIN
  IF to_regprocedure('public.backfill_order_items()') IS NOT NULL THEN
    PERFORM public.backfill_order_items();
  END IF;
END
$$;

COMMIT;
