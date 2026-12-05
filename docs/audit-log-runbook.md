# Audit log: operations runbook

For whoever runs the server. The design is in `docs/plans/audit-logging.md`; this page is only what you do with it.

## What is kept, and for how long

| Data | Where | Kept |
|---|---|---|
| `audit` events (money, menu, tables, staff, platform decisions) | `public.audit_log`, category `audit` | 24 months |
| `security` events (sign-ins, lockouts, resets, refusals) with client address and user agent | `public.audit_log`, category `security` | 90 days |
| Older account and permission history | `account_audit_log`, `permission_audit_log` | not pruned (as before) |
| Fallback lines for a write that failed | container stdout | until Docker rotates them (see below) |

The numbers are `AUDIT_RETENTION` in `lib/audit/record.ts` and the arguments of `pruneAuditLog` in `lib/jobs/housekeeping.ts`. Changing one means changing both, and the 24 months should be confirmed with whoever handles tax and record-keeping duties. The `payments` table itself is never pruned.

Rows leave only through `public.prune_audit_log(audit_months, security_days, limit)`. Nothing else can update, delete or truncate the table (triggers refuse it).

## The daily prune

`runDailyHousekeeping` (from `lib/jobs/tick.ts`) claims `audit_prune` once a day and deletes up to 5,000 expired rows per batch, for at most 5 seconds. While expired rows remain, it gives the day's claim back, so the next tick carries on. It logs one JSON line:

```json
{"level":"info","msg":"audit_prune","deleted":5000,"batches":1,"backlog":true,"oldestExpiredAt":"2026-01-03T09:12:00.000Z"}
```

- `backlog: true` after a run is normal while a large backlog drains (the next tick continues).
- `level: "error"` means the oldest expired row is more than a day past its retention: pruning has been failing or is not keeping up. Look for `audit_prune failed` lines and for the tick not running at all.
- To see the state by hand:

```sql
SELECT category, count(*) AS expired, min(at) AS oldest
  FROM public.audit_log
 WHERE (category = 'audit'    AND at < now() - interval '24 months')
    OR (category = 'security' AND at < now() - interval '90 days')
 GROUP BY category;
```

- To prune by hand (repeat until it returns less than the limit):

```sql
SELECT public.prune_audit_log(24, 90, 5000);
```

## Backups and restores

Backups contain `audit_log`, including security rows with addresses. Pruning the live table does not delete rows from existing backups, so **do not claim a 90-day erasure guarantee** unless backup expiry matches (keep security-bearing backups no longer than 90 days, or accept that backups hold older rows and say so).

After restoring a database, **run the overdue prune before anyone can open Activity**: a restore brings back rows that were already deleted from the live table.

1. Restore, but keep the app stopped (or `AUDIT_LOG_UI_ENABLED` off).
2. Run `SELECT public.prune_audit_log(24, 90, 5000);` until it returns less than 5000.
3. Start the app.

## Container logs

`deploy/app/docker-compose.yml` uses the `json-file` driver with `max-size: 10m`, `max-file: 3` for each container. That rotates by **size, not by age**. On a busy server the log turns over in hours; on a quiet one it can hold lines for much longer than 90 days.

Why it matters: when an audit insert fails after the response, the sanitized envelope is written to stderr as `{"audit_write_failed": {...}}` so it can be replayed. That line **never carries the client address or user agent** (`fallbackLine` in `lib/audit/record.ts` blanks them), so rotation by size cannot keep an address longer than the 90 days of the table. It still holds the event's actor, restaurant, action and time, which are the same kind of data the `audit` rows keep for 24 months. A security event replayed from such a line is restored without an address.

Lines written by `lib/log.ts` are one JSON object each (`level`, `msg`, and `requestId`, `actorId`, `businessId` when known). They never contain an address, a user agent, an e-mail address, a password, a code or a token. `requestId` is the same id stored on the audit rows of that request, so a line can be matched to its rows (`x-request-id` is also on the response).

## Replaying a lost write

Container logs are a recovery aid, not a record: a crash before the write, or a rotated log, leaves nothing to replay.

If a `{"audit_write_failed": ...}` line is found in time, `replayAuditEnvelope` (`lib/audit/record.ts`) puts it back: it validates the envelope again through the same builder, keeps the original event id and time (a security event comes back without an address, because the line never had one), skips a row already past its retention, and does nothing if the row is already there. There is **no command-line script** for this: `scripts/` has no TypeScript runtime, so replay means running that function from a one-off script with a TypeScript runner (for example `npx tsx`, installed for the occasion). Because the event id is kept, running the same line twice is safe.

`{"audit_refused": "<code>", "action": "..."}` lines mean an event was refused before any write (an unknown action or a bad id). They carry no payload; they are a bug to fix, not something to replay.

## Switches

| Variable | Effect |
|---|---|
| `AUDIT_LOG_UI_ENABLED=true` | Shows Activity (owner, restaurant admins, platform) and redirects the old account history to it. Off: nothing changes for admins. |
| `AUDIT_DENIED_ENABLED=true` | Records `access.denied` when a signed-in person is refused at the permission guard (one row per person and permission per minute). Leave it off for the first release that has the writers: an older page can call a guarded action on load, and that would fill the log with refusals. Turn it on after a release has run cleanly. |

Writers for everything else are always on; they cannot be switched off.

## Coverage

`lib/audit/coverage.ts` classifies every server action and route as audited, read-only or exempt (with the reason in words); `__tests__/audit-coverage.test.ts` fails when a new one is not listed, and no "to do" status exists. A new action that changes data needs a registered event in `lib/audit/events.ts` (the allowlist of what each event may carry), a writer, and a line in the coverage file.
