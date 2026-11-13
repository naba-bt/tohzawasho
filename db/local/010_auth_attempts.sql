-- Failed sign-in and password-reset attempts, used to rate limit by IP and by account.
-- `key` is the lowercased email/username or the client IP; rows older than a day are pruned.
-- Safe to re-run.
CREATE TABLE IF NOT EXISTS public.auth_attempts (
  id bigserial PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('login_ip', 'login_account', 'reset_account')),
  key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_attempts_lookup_idx
  ON public.auth_attempts (kind, key, created_at DESC);
