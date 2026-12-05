-- 057_audit_log.sql
-- Audit and access logging, phase 1 (docs/plans/audit-logging.md). EXPAND step (plan 14.9, D29): new objects only. No
-- existing table, column or constraint changes, so the previous app version runs unchanged against this schema.
--
--   audit_log        Who did what, to what, and when ('audit'), and who got in, who tried and who was refused
--                    ('security'). Append-only. No foreign keys on purpose: the history must outlive the person, the
--                    restaurant and the row it describes. No CHECK on `action`: the list lives in lib/audit/events.ts,
--                    so a new event needs no migration (048, 052 and 054 each had to rewrite one).
--   prune_audit_log  The only way rows leave. Retention is decided by the caller (audit months, security days).
--   audit_feed       audit_log together with the two older audit tables (account_audit_log, permission_audit_log),
--                    mapped to the same columns and to canonical action names. Every screen reads this view, so history
--                    written before this migration shows up with no backfill and the old writers stay as they are.
--
-- Safe to run again.

BEGIN;

CREATE TABLE IF NOT EXISTS public.audit_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,   -- storage identity; the feed pages by (at, feed_id)
  event_id      uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),    -- replay and de-duplication; the app may supply it
  at            timestamptz NOT NULL DEFAULT now(),                -- the original event time, kept on replay
  category      text NOT NULL CHECK (category IN ('audit', 'security')),
  action        text NOT NULL,                                     -- 'menu.item.update'
  outcome       text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'denied', 'failed')),
  actor_id      uuid,                                              -- null: nobody signed in (a failed sign-in)
  actor_role    text,
  actor_label   text,                                              -- username or email at the time
  business_id   uuid,                                              -- null = platform level
  target_type   text,
  target_id     text,
  target_label  text,
  changes       jsonb NOT NULL DEFAULT '{}'::jsonb,                -- { "price": { "from": 120, "to": 140 } }, allowlisted fields only
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb,                -- never secrets (plan section 6)
  request_id    text,
  ip            text,                                              -- security events only
  user_agent    text,                                              -- security events only
  CONSTRAINT audit_log_network_only_on_security CHECK (category = 'security' OR (ip IS NULL AND user_agent IS NULL))
);

CREATE INDEX IF NOT EXISTS audit_log_business_idx ON public.audit_log (business_id, at DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_log_actor_idx    ON public.audit_log (actor_id, at DESC);
CREATE INDEX IF NOT EXISTS audit_log_platform_idx ON public.audit_log (at DESC, id DESC) WHERE business_id IS NULL;
CREATE INDEX IF NOT EXISTS audit_log_security_idx ON public.audit_log (category, at DESC) WHERE category = 'security';
-- Retention pruning walks one category in time order and stops at its cutoff, so it never reads rows that are still live.
CREATE INDEX IF NOT EXISTS audit_log_category_at_idx ON public.audit_log (category, at);

-- Append-only. A bug or a careless statement cannot rewrite or remove history; only prune_audit_log (below) may delete,
-- and only by setting a transaction-local flag. This does not stop someone with full database access, who can set the
-- flag too (plan decision 7): it stops mistakes, not an attacker.
CREATE OR REPLACE FUNCTION public.audit_log_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.audit_prune', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS audit_log_append_only_rows ON public.audit_log;
CREATE TRIGGER audit_log_append_only_rows
  BEFORE UPDATE OR DELETE ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION public.audit_log_append_only();

DROP TRIGGER IF EXISTS audit_log_append_only_truncate ON public.audit_log;
CREATE TRIGGER audit_log_append_only_truncate
  BEFORE TRUNCATE ON public.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.audit_log_append_only();

-- Deletes at most p_limit rows past their retention and returns how many. Arguments are checked, and the bypass flag is
-- put back as it was before returning, so later statements in the same transaction do not inherit it.
CREATE OR REPLACE FUNCTION public.prune_audit_log(p_audit_months integer, p_security_days integer, p_limit integer)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  previous text := current_setting('app.audit_prune', true);
  deleted integer;
  more_deleted integer;
BEGIN
  IF p_audit_months IS NULL OR p_audit_months < 1 OR p_security_days IS NULL OR p_security_days < 1
     OR p_limit IS NULL OR p_limit < 1 THEN
    RAISE EXCEPTION 'prune_audit_log: retention and limit must be positive';
  END IF;
  PERFORM set_config('app.audit_prune', 'on', true);
  -- One bounded delete per category, each an index range scan on (category, at) that ends at its own cutoff.
  WITH doomed AS (
    SELECT id FROM public.audit_log
     WHERE category = 'audit' AND at < now() - make_interval(months => p_audit_months)
     ORDER BY at
     LIMIT p_limit
  )
  DELETE FROM public.audit_log a USING doomed d WHERE a.id = d.id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  IF deleted < p_limit THEN
    WITH doomed AS (
      SELECT id FROM public.audit_log
       WHERE category = 'security' AND at < now() - make_interval(days => p_security_days)
       ORDER BY at
       LIMIT p_limit - deleted
    )
    DELETE FROM public.audit_log a USING doomed d WHERE a.id = d.id;
    GET DIAGNOSTICS more_deleted = ROW_COUNT;
    deleted := deleted + more_deleted;
  END IF;
  PERFORM set_config('app.audit_prune', COALESCE(previous, ''), true);
  RETURN deleted;
END;
$$;

-- Not callable by an arbitrary database role. (The application's own role owns it and can; the append-only guard stops
-- mistakes and other roles, not the application's role: see docs/audit-log-runbook.md.)
REVOKE ALL ON FUNCTION public.prune_audit_log(integer, integer, integer) FROM PUBLIC;

-- One feed over all three sources. Canonical action names come from an explicit mapping, never from prefixing the stored
-- string (plan 4.1); a stored action this mapping does not know becomes 'legacy.unmapped', which no viewer is allowed to
-- see, and a test fails until the mapping is extended. Legacy rows keep their own identity in feed_id ('acct:<uuid>',
-- 'perm:<uuid>'): the bigint id and the event_id belong to audit_log only. Legacy actor labels and network metadata are
-- NULL, not invented.
CREATE OR REPLACE VIEW public.audit_feed AS
  SELECT
    'a:' || l.id::text AS feed_id,
    l.id, l.event_id, l.at, l.category, l.action, l.outcome,
    l.actor_id, l.actor_role, l.actor_label, l.business_id,
    l.target_type, l.target_id, l.target_label,
    l.changes, l.detail, l.request_id, l.ip, l.user_agent
  FROM public.audit_log l
  UNION ALL
  SELECT
    'acct:' || a.id::text,
    NULL::bigint, NULL::uuid, a.at,
    CASE a.action WHEN 'recovery' THEN 'security' ELSE 'audit' END,
    CASE a.action
      WHEN 'create'          THEN 'account.create'
      WHEN 'remove'          THEN 'account.remove'
      WHEN 'role_change'     THEN 'account.role.change'
      WHEN 'employer_change' THEN 'account.employer.change'
      WHEN 'password_reset'  THEN 'account.password.reset'
      WHEN 'username_change' THEN 'account.username.change'
      WHEN 'invite_create'   THEN 'invite.create'
      WHEN 'invite_resend'   THEN 'invite.resend'
      WHEN 'invite_revoke'   THEN 'invite.revoke'
      WHEN 'recovery'        THEN 'auth.recovery'
      ELSE 'legacy.unmapped'
    END,
    'success',
    a.actor_id, a.actor_role, NULL::text, a.business_id,
    'user', a.target_id::text, a.target_label,
    jsonb_strip_nulls(jsonb_build_object(
      'role', CASE WHEN a.from_role IS NOT NULL OR a.to_role IS NOT NULL
                   THEN jsonb_build_object('from', a.from_role, 'to', a.to_role) END)),
    a.detail, NULL::text, NULL::text, NULL::text
  FROM public.account_audit_log a
  UNION ALL
  SELECT
    'perm:' || p.id::text,
    NULL::bigint, NULL::uuid, p.at,
    'audit',
    CASE WHEN p.granted THEN 'permission.grant' ELSE 'permission.revoke' END,
    'success',
    p.actor_id, p.actor_role, NULL::text, p.business_id,
    'permission', p.permission, p.permission,
    '{}'::jsonb,
    jsonb_build_object('role', p.role, 'permission', p.permission),
    NULL::text, NULL::text, NULL::text
  FROM public.permission_audit_log p;

COMMIT;
