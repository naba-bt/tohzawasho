-- Supabase Storage Setup for Toh Zawa Sho
-- Run this SQL in your Supabase SQL Editor

-- ================================================
-- 1. CREATE STORAGE BUCKETS
-- ================================================

-- Create bucket for business licenses
INSERT INTO storage.buckets (id, name, public)
VALUES ('business-licenses', 'business-licenses', true)
ON CONFLICT (id) DO NOTHING;

-- Create bucket for menu item images
INSERT INTO storage.buckets (id, name, public)
VALUES ('menu-items', 'menu-items', true)
ON CONFLICT (id) DO NOTHING;

-- Create bucket for business images (logos and cover photos)
INSERT INTO storage.buckets (id, name, public)
VALUES ('business-images', 'business-images', true)
ON CONFLICT (id) DO NOTHING;

-- ================================================
-- 2. STORAGE POLICIES FOR BUSINESS LICENSES
-- ================================================

-- Policy: Allow authenticated users to upload their own business license
CREATE POLICY "Users can upload their own business license"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'business-licenses' AND
  auth.uid()::text = (storage.foldername(name))[1]
);

-- Policy: Allow public read access to all business licenses
CREATE POLICY "Public read access to business licenses"
ON storage.objects
FOR SELECT
TO public
USING (bucket_id = 'business-licenses');

-- Policy: Allow users to update their own business license
CREATE POLICY "Users can update their own business license"
ON storage.objects
FOR UPDATE
TO authenticated
USING (
  bucket_id = 'business-licenses' AND
  auth.uid()::text = (storage.foldername(name))[1]
)
WITH CHECK (
  bucket_id = 'business-licenses' AND
  auth.uid()::text = (storage.foldername(name))[1]
);

-- Policy: Allow users to delete their own business license
CREATE POLICY "Users can delete their own business license"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'business-licenses' AND
  auth.uid()::text = (storage.foldername(name))[1]
);

-- ================================================
-- 3. STORAGE POLICIES FOR MENU ITEMS
-- ================================================

-- Policy: Allow authenticated users to upload menu item images
CREATE POLICY "Authenticated users can upload menu items"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (bucket_id = 'menu-items');

-- Policy: Allow public read access to all menu item images
CREATE POLICY "Public read access to menu items"
ON storage.objects
FOR SELECT
TO public
USING (bucket_id = 'menu-items');

-- Policy: Allow authenticated users to update menu item images
CREATE POLICY "Authenticated users can update menu items"
ON storage.objects
FOR UPDATE
TO authenticated
USING (bucket_id = 'menu-items')
WITH CHECK (bucket_id = 'menu-items');

-- Policy: Allow authenticated users to delete menu item images
CREATE POLICY "Authenticated users can delete menu items"
ON storage.objects
FOR DELETE
TO authenticated
USING (bucket_id = 'menu-items');

-- ================================================
-- 4. STORAGE POLICIES FOR BUSINESS IMAGES
-- ================================================

-- Policy: Allow authenticated users to upload business images
CREATE POLICY "Authenticated users can upload business images"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (bucket_id = 'business-images');

-- Policy: Allow public read access to business images
CREATE POLICY "Public read access to business images"
ON storage.objects
FOR SELECT
TO public
USING (bucket_id = 'business-images');

-- Policy: Allow authenticated users to update business images
CREATE POLICY "Authenticated users can update business images"
ON storage.objects
FOR UPDATE
TO authenticated
USING (bucket_id = 'business-images')
WITH CHECK (bucket_id = 'business-images');

-- Policy: Allow authenticated users to delete business images
CREATE POLICY "Authenticated users can delete business images"
ON storage.objects
FOR DELETE
TO authenticated
USING (bucket_id = 'business-images');

-- ================================================
-- 5. VERIFY BUCKETS AND POLICIES
-- ================================================

-- Check buckets
SELECT * FROM storage.buckets WHERE id IN ('business-licenses', 'menu-items');

-- Check policies
SELECT * FROM pg_policies WHERE tablename = 'objects' AND schemaname = 'storage';
