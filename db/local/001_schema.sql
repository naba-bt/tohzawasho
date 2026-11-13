-- Local plain-Postgres schema for tohzawasho (no Supabase).
-- Derived from schema.sql with these changes:
--   * auth.users replaced by public.users (same UUIDs will be copied over)
--   * tables ordered so every FK target exists first
--   * restaurant_tables.public_token added (stable QR token, see docs/postgres-migration-plan.md)
--   * foreign keys have no ON DELETE rules here; 007_on_delete_rules.sql adds the live ones
-- Run:  psql -d tohzawasho_dev -f db/local/001_schema.sql, then the numbered files in order

BEGIN;

CREATE TABLE public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.user_profiles (
  id uuid NOT NULL,
  business_name text NOT NULL,
  phone_number text NOT NULL,
  business_license_url text,
  role text NOT NULL CHECK (role = ANY (ARRAY['super-admin','restaurant-owner','waiter','kitchen'])),
  status text NOT NULL DEFAULT 'pending' CHECK (status = ANY (ARRAY['pending','approved','rejected'])),
  first_login boolean NOT NULL DEFAULT true,
  username text UNIQUE,
  employer_business_id uuid,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT user_profiles_pkey PRIMARY KEY (id),
  CONSTRAINT user_profiles_id_fkey FOREIGN KEY (id) REFERENCES public.users(id)
);

CREATE TABLE public.business_information (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  business_type text NOT NULL,
  location text NOT NULL,
  logo_url text,
  cover_photo_url text,
  description text,
  gst_rate numeric NOT NULL DEFAULT 0,
  service_charge_rate numeric NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT business_information_pkey PRIMARY KEY (id),
  CONSTRAINT business_information_user_id_key UNIQUE (user_id),
  CONSTRAINT business_information_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id),
  CONSTRAINT fk_user_profiles FOREIGN KEY (user_id) REFERENCES public.user_profiles(id)
);

-- user_profiles.employer_business_id -> business_information (circular, added after both exist)
ALTER TABLE public.user_profiles
  ADD CONSTRAINT user_profiles_employer_business_id_fkey
  FOREIGN KEY (employer_business_id) REFERENCES public.business_information(id);

CREATE TABLE public.business_hours (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  day_of_week text NOT NULL CHECK (day_of_week = ANY (ARRAY['monday','tuesday','wednesday','thursday','friday','saturday','sunday'])),
  opening_time time NOT NULL,
  closing_time time NOT NULL,
  is_closed boolean DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT business_hours_pkey PRIMARY KEY (id),
  CONSTRAINT business_hours_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.business_information(id)
);

CREATE TABLE public.menu_categories (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  name text NOT NULL,
  description text,
  display_order integer NOT NULL DEFAULT 0,
  is_active boolean DEFAULT true,
  template_id text,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT menu_categories_pkey PRIMARY KEY (id),
  CONSTRAINT menu_categories_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.business_information(id)
);

CREATE TABLE public.menu_items (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL,
  name text NOT NULL,
  description text,
  image_url text,
  is_available boolean DEFAULT true,
  is_vegetarian boolean,
  display_order integer NOT NULL DEFAULT 0,
  template_item_id text,
  is_custom boolean DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  has_multiple_sizes boolean DEFAULT false,
  CONSTRAINT menu_items_pkey PRIMARY KEY (id),
  CONSTRAINT menu_items_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.menu_categories(id)
);

CREATE TABLE public.menu_item_sizes (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL,
  size_name text NOT NULL,
  price numeric NOT NULL,
  display_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT menu_item_sizes_pkey PRIMARY KEY (id),
  CONSTRAINT menu_item_sizes_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.menu_items(id)
);

CREATE TABLE public.menu_setup_status (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL UNIQUE,
  is_setup_complete boolean DEFAULT false,
  setup_completed_at timestamptz,
  total_categories integer DEFAULT 0,
  total_items integer DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT menu_setup_status_pkey PRIMARY KEY (id),
  CONSTRAINT menu_setup_status_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.business_information(id)
);

CREATE TABLE public.password_reset_tokens (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  email text NOT NULL,
  token text NOT NULL UNIQUE,
  otp_code text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '5 minutes'),
  used boolean DEFAULT false,
  attempts integer DEFAULT 0,
  max_attempts integer DEFAULT 3,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  CONSTRAINT password_reset_tokens_pkey PRIMARY KEY (id),
  CONSTRAINT password_reset_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id)
);

CREATE TABLE public.signup_requests (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid,
  business_name text NOT NULL,
  email text NOT NULL,
  phone_number text NOT NULL,
  business_license_url text,
  status text NOT NULL DEFAULT 'pending' CHECK (status = ANY (ARRAY['pending','approved','rejected'])),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  reviewed_at timestamptz,
  reviewed_by uuid,
  CONSTRAINT signup_requests_pkey PRIMARY KEY (id),
  CONSTRAINT signup_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id),
  CONSTRAINT signup_requests_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES public.users(id)
);

CREATE TABLE public.restaurant_tables (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  table_number text NOT NULL,
  is_active boolean DEFAULT true,
  qr_code_url text, -- deprecated: QR is derived from public_token
  public_token text NOT NULL DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT restaurant_tables_pkey PRIMARY KEY (id),
  CONSTRAINT restaurant_tables_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.business_information(id)
);
CREATE UNIQUE INDEX restaurant_tables_public_token_key ON public.restaurant_tables (public_token);

CREATE TABLE public.orders (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  table_id uuid NOT NULL,
  items jsonb NOT NULL,
  special_note text,
  subtotal numeric NOT NULL DEFAULT 0,
  gst_rate numeric NOT NULL DEFAULT 0,
  service_charge_rate numeric NOT NULL DEFAULT 0,
  total numeric NOT NULL,
  payment_status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT orders_pkey PRIMARY KEY (id),
  CONSTRAINT orders_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.business_information(id),
  CONSTRAINT orders_table_id_fkey FOREIGN KEY (table_id) REFERENCES public.restaurant_tables(id),
  CONSTRAINT orders_payment_status_check CHECK (payment_status = ANY (ARRAY['pending','completed']))
);
CREATE UNIQUE INDEX orders_one_pending_order_per_table_idx
  ON public.orders (table_id) WHERE payment_status = 'pending';

CREATE TABLE public.payments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  business_id uuid NOT NULL,
  phone_number text,
  journal_number text,
  bank_name text,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  payment_mode text NOT NULL DEFAULT 'pay_all',
  split_strategy text NOT NULL DEFAULT 'none',
  total_amount numeric NOT NULL,
  participant_count integer NOT NULL DEFAULT 1,
  participants_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT payments_pkey PRIMARY KEY (id),
  CONSTRAINT payments_order_id_unique UNIQUE (order_id),
  CONSTRAINT payments_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.business_information(id),
  CONSTRAINT payments_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id),
  CONSTRAINT payments_split_strategy_check CHECK (split_strategy = ANY (ARRAY['none','equal','by_item','percentage'])),
  CONSTRAINT payments_participant_count_check CHECK (participant_count > 0),
  CONSTRAINT payments_payment_mode_check CHECK (payment_mode = ANY (ARRAY['pay_all','split_bill'])),
  CONSTRAINT payments_bank_name_check CHECK (bank_name = ANY (ARRAY['Cash','BDBL ePay','BNB MyPay','BNB mPay','DK Bank','DrukPay','eTeeru','goBOB','mBOB','tPay']))
);

-- Helpful lookup indexes (Postgres does not index FK columns automatically)
CREATE INDEX ON public.orders (business_id, created_at DESC);
CREATE INDEX ON public.restaurant_tables (business_id);
CREATE INDEX ON public.menu_categories (business_id);
CREATE INDEX ON public.menu_items (category_id);
CREATE INDEX ON public.menu_item_sizes (item_id);
CREATE INDEX ON public.payments (business_id);

COMMIT;
