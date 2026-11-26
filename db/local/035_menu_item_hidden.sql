-- 035_menu_item_hidden.sql
-- A dish the restaurant keeps on its menu but does not want guests to see or order (a seasonal dish, one
-- being reworked). It is different from sold out, which guests still see. False for every existing dish,
-- so nothing changes until the owner hides one. Safe to run again.
ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS is_hidden boolean NOT NULL DEFAULT false;
