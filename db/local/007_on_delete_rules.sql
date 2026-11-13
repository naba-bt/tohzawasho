-- Mirrors the live Supabase foreign-key delete rules (docs/rls-export/fk-constraints.csv).
-- orders, payments and signup_requests.reviewed_by stay NO ACTION on purpose, as live:
-- a business or table with orders cannot be hard-deleted.
BEGIN;

-- User deletion cascades to the profile, business, reset tokens and signup request.
ALTER TABLE public.user_profiles
  DROP CONSTRAINT user_profiles_id_fkey,
  ADD CONSTRAINT user_profiles_id_fkey FOREIGN KEY (id) REFERENCES public.users(id) ON DELETE CASCADE,
  DROP CONSTRAINT user_profiles_employer_business_id_fkey,
  ADD CONSTRAINT user_profiles_employer_business_id_fkey FOREIGN KEY (employer_business_id)
    REFERENCES public.business_information(id) ON DELETE SET NULL;

ALTER TABLE public.business_information
  DROP CONSTRAINT business_information_user_id_fkey,
  ADD CONSTRAINT business_information_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE,
  DROP CONSTRAINT fk_user_profiles,
  ADD CONSTRAINT fk_user_profiles FOREIGN KEY (user_id) REFERENCES public.user_profiles(id) ON DELETE CASCADE;

ALTER TABLE public.password_reset_tokens
  DROP CONSTRAINT password_reset_tokens_user_id_fkey,
  ADD CONSTRAINT password_reset_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE public.signup_requests
  DROP CONSTRAINT signup_requests_user_id_fkey,
  ADD CONSTRAINT signup_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

-- Business deletion cascades to its hours, menu, setup status and tables.
ALTER TABLE public.business_hours
  DROP CONSTRAINT business_hours_business_id_fkey,
  ADD CONSTRAINT business_hours_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.business_information(id) ON DELETE CASCADE;

ALTER TABLE public.menu_categories
  DROP CONSTRAINT menu_categories_business_id_fkey,
  ADD CONSTRAINT menu_categories_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.business_information(id) ON DELETE CASCADE;

ALTER TABLE public.menu_setup_status
  DROP CONSTRAINT menu_setup_status_business_id_fkey,
  ADD CONSTRAINT menu_setup_status_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.business_information(id) ON DELETE CASCADE;

ALTER TABLE public.restaurant_tables
  DROP CONSTRAINT restaurant_tables_business_id_fkey,
  ADD CONSTRAINT restaurant_tables_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.business_information(id) ON DELETE CASCADE;

-- Category deletion cascades to its items, and items to their sizes.
ALTER TABLE public.menu_items
  DROP CONSTRAINT menu_items_category_id_fkey,
  ADD CONSTRAINT menu_items_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.menu_categories(id) ON DELETE CASCADE;

ALTER TABLE public.menu_item_sizes
  DROP CONSTRAINT menu_item_sizes_item_id_fkey,
  ADD CONSTRAINT menu_item_sizes_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.menu_items(id) ON DELETE CASCADE;

COMMIT;
