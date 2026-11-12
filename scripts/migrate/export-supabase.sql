-- Run in the Supabase SQL editor (read-only: one SELECT). Returns ONE row with ONE column,
-- `payload`, holding every table as JSON plus row counts and the live column list.
-- Copy the cell's value (or download the CSV) into  migration-data/export.json  and run
--   node scripts/migrate/import.mjs --file migration-data/export.json --db <target db url> --wipe
-- The file contains password hashes and personal data: keep it out of git and delete it afterwards.
SELECT json_build_object(
  'exported_at', now(),
  -- auth.users is renamed to the local public.users columns
  'users', (SELECT coalesce(json_agg(json_build_object(
              'id', id, 'email', email, 'password_hash', encrypted_password,
              'created_at', created_at, 'updated_at', updated_at)), '[]'::json)
            FROM auth.users),
  'user_profiles',         (SELECT coalesce(json_agg(t), '[]'::json) FROM public.user_profiles t),
  'business_information',  (SELECT coalesce(json_agg(t), '[]'::json) FROM public.business_information t),
  'business_hours',        (SELECT coalesce(json_agg(t), '[]'::json) FROM public.business_hours t),
  'menu_categories',       (SELECT coalesce(json_agg(t), '[]'::json) FROM public.menu_categories t),
  'menu_items',            (SELECT coalesce(json_agg(t), '[]'::json) FROM public.menu_items t),
  'menu_item_sizes',       (SELECT coalesce(json_agg(t), '[]'::json) FROM public.menu_item_sizes t),
  'menu_setup_status',     (SELECT coalesce(json_agg(t), '[]'::json) FROM public.menu_setup_status t),
  'restaurant_tables',     (SELECT coalesce(json_agg(t), '[]'::json) FROM public.restaurant_tables t),
  'orders',                (SELECT coalesce(json_agg(t), '[]'::json) FROM public.orders t),
  'payments',              (SELECT coalesce(json_agg(t), '[]'::json) FROM public.payments t),
  'signup_requests',       (SELECT coalesce(json_agg(t), '[]'::json) FROM public.signup_requests t),
  'password_reset_tokens', (SELECT coalesce(json_agg(t), '[]'::json) FROM public.password_reset_tokens t),
  -- counts taken in the same statement, used by the importer to prove nothing was lost
  'counts', json_build_object(
    'users', (SELECT count(*) FROM auth.users),
    'user_profiles', (SELECT count(*) FROM public.user_profiles),
    'business_information', (SELECT count(*) FROM public.business_information),
    'business_hours', (SELECT count(*) FROM public.business_hours),
    'menu_categories', (SELECT count(*) FROM public.menu_categories),
    'menu_items', (SELECT count(*) FROM public.menu_items),
    'menu_item_sizes', (SELECT count(*) FROM public.menu_item_sizes),
    'menu_setup_status', (SELECT count(*) FROM public.menu_setup_status),
    'restaurant_tables', (SELECT count(*) FROM public.restaurant_tables),
    'orders', (SELECT count(*) FROM public.orders),
    'payments', (SELECT count(*) FROM public.payments),
    'signup_requests', (SELECT count(*) FROM public.signup_requests),
    'password_reset_tokens', (SELECT count(*) FROM public.password_reset_tokens)),
  -- live columns, so the importer can report schema drift against the local schema
  'columns', (SELECT json_agg(json_build_object('table', table_name, 'column', column_name, 'type', data_type))
              FROM information_schema.columns WHERE table_schema = 'public')
) AS payload;
