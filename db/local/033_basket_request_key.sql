-- A record of each dish-add request (audit F04, issue #121). EXPAND step (plan 14.9, D29): one new table; the previous
-- app version never reads or writes it, so a deploy in either direction is safe.
--
-- A phone whose "add" got no answer cannot tell whether the dish was added, so it asks again with the same key. The
-- server answers a key it has already handled with the row that request made, instead of adding the dish a second
-- time. The record is kept apart from the list row ON PURPOSE: if the row is removed meanwhile (the captain, or a
-- second tab), the retry must not bring the dish back. A request made without a key (a page from before this) is
-- never recorded.
--
-- Rows go with their device (and so with the session) through the cascade.
--
-- Safe to run again.

BEGIN;

CREATE TABLE IF NOT EXISTS public.basket_add_requests (
  device_id uuid NOT NULL REFERENCES public.table_session_devices(id) ON DELETE CASCADE,
  client_request_id text NOT NULL CHECK (length(client_request_id) BETWEEN 8 AND 64),
  row_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, client_request_id)
);

COMMENT ON TABLE public.basket_add_requests IS
  'One row per keyed press of Add: the list row it made (row_id, which may have been removed since). Lets a repeated request report the original outcome without adding the dish again.';

COMMIT;
