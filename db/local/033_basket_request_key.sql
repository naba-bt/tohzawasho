-- A request key on a dish added to the shared list (audit F04, issue #121). EXPAND step (plan 14.9, D29): one new
-- nullable column and a partial unique index; the previous app version never reads or writes the column, so a deploy
-- in either direction is safe.
--
-- A phone whose "add" got no answer cannot tell whether the dish was added. Asking again with the same key lets the
-- server say "that one is already on the list" instead of adding it a second time. A row added without a key (a page
-- from before this) is never matched.
--
-- Safe to run again.

BEGIN;

ALTER TABLE public.basket_items
  ADD COLUMN IF NOT EXISTS client_request_id text CHECK (client_request_id IS NULL OR length(client_request_id) BETWEEN 8 AND 64);

CREATE UNIQUE INDEX IF NOT EXISTS basket_items_request_key_idx
  ON public.basket_items (device_id, client_request_id) WHERE client_request_id IS NOT NULL;

COMMENT ON COLUMN public.basket_items.client_request_id IS
  'Made up by the phone for one press of Add and sent again if the answer was lost; one row per (device, key). Null for rows added without a key.';

COMMIT;
