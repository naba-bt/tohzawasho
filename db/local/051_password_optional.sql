-- 048: an account may have no password (it signs in with Google only).
--
-- Expand-only and safe to ship BEFORE any such account exists: the application now refuses a NULL hash in
-- every password check (authenticate, reauth, password reset), so loosening the column changes nothing a
-- person can see until the Google invite/sign-up flow starts creating accounts without a password.
-- Old application versions still read the column as before; none of them inserts NULL.
ALTER TABLE public.users ALTER COLUMN password_hash DROP NOT NULL;
