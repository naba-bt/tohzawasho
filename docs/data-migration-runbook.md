# Data migration runbook: Supabase to local Postgres

Tools live in `scripts/migrate/`. They were tested end to end on a scratch database built from the seeded
data (row-for-row identical, failure paths roll back). They have **not** yet run against real Supabase data.

| Step | Tool |
|---|---|
| Export all tables from Supabase | `scripts/migrate/export-supabase.sql` (one SELECT in the Supabase SQL editor) |
| Load and verify | `node scripts/migrate/import.mjs --file migration-data/export.json --db <url> --wipe` |
| Copy files and rewrite URLs | `node scripts/migrate/copy-storage.mjs --db <url> [--storage-dir dir] [--dry-run]` |

`migration-data/` is gitignored. The export holds password hashes and personal data: do not commit or
share it, and delete it after cutover.

## Rehearsal (do this first, on your Mac)

1. Create a scratch database and apply the schema in order:
   `createdb tohzawasho_rehearsal`, then `db/local/001_schema.sql`, `003_sessions.sql`,
   `004_table_archive.sql`, `005_order_notify.sql`, `007_on_delete_rules.sql`,
   `008_main_performance.sql` (the `get_peak_hours` function and the performance indexes; without it
   Peak Hours analytics fails), `009_business_user_unique.sql`, `010_auth_attempts.sql`,
   `011_table_legacy_redirect.sql` and `012_payment_qr.sql` (not `002_seed.sql`, which wipes the database and refuses to run
   unless the database name contains dev, test, rehearsal or scratch). There is no `006`: that number
   was skipped and no file was ever committed under it.
2. Run `export-supabase.sql` in the Supabase SQL editor. Copy the single `payload` cell (or download the
   CSV) to `migration-data/export.json`. Three shapes are accepted: the bare object, the SQL editor's
   "Copy as JSON" (`[{"payload": {...}}]`), and the CSV download. If the JSON is on the clipboard,
   `mkdir -p migration-data && pbpaste > migration-data/export.json` saves it. Copy files with your own
   terminal; the Claude session cannot read Downloads.
3. Run the importer against the rehearsal database. It prints exported / in-file / loaded counts per table
   and stops, rolling back, if anything disagrees. It also checks that every user has a bcrypt hash and a
   profile, every table has a unique token, and reports schema drift between live and local columns.
4. `copy-storage.mjs --dry-run` first (counts URLs per bucket and lists non-storage URLs), then for real.
   Any URL it could not download stays unchanged and is listed; fix or accept those before cutover.
5. Point `.env.local` at the rehearsal database and `STORAGE_DIR` at the copied folder, start the app, and
   check: owner login with a real password, staff login, the tables page, a menu with images, an old
   `/menu/<businessId>/<tableId>` link still opening the menu (and no longer opening it after Replace QR on that table), a licence file visible only to the super-admin, and the
   live order page.

## Known data quirk: duplicate business hours

Live RLS has no DELETE policy on `business_hours`, so the profile edit (delete old hours, insert new)
silently kept the old rows and every edit stacked a new full set. The first real export had 14 rows for one
business: each weekday twice. The importer warns about this, and `--dedupe-hours` keeps the newest row per
business and day. The local app has no RLS, so the delete works and this cannot recur.

## Things the import does on purpose

- **Sessions are not copied.** Everyone logs in again once.
- **`public_token` is generated** for every table because live has no such column. A second import
  regenerates them, which would change QR codes. Import into production **once**, then print QRs from it.
  Never re-run `--wipe` on production after QRs are printed.
- Passwords keep working: Supabase `$2a$` bcrypt hashes are compared as they are.
- `auth.users` rows without an email or hash (OAuth or phone-only accounts) abort the import with their ids.
- **Order lines.** Live keeps them as a JSON array on each order; the new schema keeps them as rows in
  `order_items` (migration 013). The importer converts them after loading (`backfill_order_items()`): every
  line gets a fresh UUID, the old `line-...` id is kept in `legacy_line_id` (empty when the old line had none),
  and `verify_order_items()` compares every order's line count and sum of unit price x quantity before and
  after. A difference stops the import. An order whose stored subtotal never matched its own lines is listed
  as a warning and left as it was. The `orders.items` JSON is kept and stays in step with the rows.
  If the previous app version edits an already-converted order (a deploy window, a rollback), the JSON is the
  newer truth: the new app brings the rows up to date from it before every change it makes, and
  `select * from backfill_order_items()` does it for all orders at once (the `orders_resynced` column).
- The importer refuses databases whose name does not contain rehearsal, dev, test or scratch, unless
  `--allow-any-db` is passed. Production needs that flag deliberately.

## Cutover outline

1. Announce a short freeze. Stop new orders: put Supabase in maintenance, or stop the clients' app use.
2. Run the export again for the final data.
3. Import into the production database on the VPS (`--allow-any-db`), run `copy-storage.mjs`.
4. Switch the domain and environment to the new app, smoke test, then print table QRs.
5. Keep Supabase untouched (read-only) for a week as the rollback, then delete it. Delete `migration-data/`.

Rollback before QRs are printed: point the app back at Supabase. After QRs are printed there is no
rollback to the old URL scheme without reprinting, so do not print until the smoke test passes.

## Scheduled housekeeping

`POST /api/auth/cleanup-expired-tokens` deletes expired password-reset tokens, expired sessions and
login-throttling rows older than a day. It needs the `CRON_SECRET` environment variable and refuses
every call while it is unset. Run it daily from cron on the VPS:

```
curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://<your-domain>/api/auth/cleanup-expired-tokens
```

`POST /api/internal/tick` is the once-a-minute runner for customer ordering (it closes tables whose time
ran out and marks requests nobody answered). It also closes the kitchen's and the bar's prep-list batches
whose window ran out, and delivers the queued station announcements (the notification outbox: rows are
claimed with a two-minute lease, so a tick that crashed halfway is picked up by the next one). It uses
the same `CRON_SECRET` and is off while it is unset (it answers 503). Nothing a customer or the owner
sees depends on it being prompt, because every read checks expiry itself and a line placed after a
batch's time opens the next batch by itself; without the tick, closed tables and expired requests are
tidied late and a quiet station hears about its last batch late. Two ticks at once are safe (one skips
the database work; the outbox claims never overlap).

The timer is the `tick` service of the app stack (`deploy/app/docker-compose.yml`): a container that runs the
app image and calls the endpoint once a minute inside the compose network, started by every deploy. No cron
entry is needed. `deploy.sh` makes a `CRON_SECRET` in the server's `.env` when it has none (it is only ever
used between the two containers), and the tick answers are visible with
`docker logs tohzawasho-app-tick-1` (only failures are logged). To run it by hand from the host instead:

```
docker exec tohzawasho-app-app-1 node -e "fetch('http://127.0.0.1:3000/api/internal/tick',{method:'POST',headers:{authorization:'Bearer '+process.env.CRON_SECRET}}).then(r=>r.text()).then(console.log)"
```

The answer is `{"ok":true,"ran":true,"closedSessions":N,"expiredRequests":N,"closedBatches":N,"finishedBatches":N,
"pruned":{"outbox":N,"batches":N,"practice":N},"housekeeping":{"authCleanup":null},"outbox":{...}}` (the outbox part counts rows claimed, sent, retried and failed);
`"ran":false` means another tick was running. `finishedBatches` are closed batches whose lines are all ready or
served, now history; `pruned` is the history deleted by retention: sent announcements after 7 days, failed ones
after 30, finished batches after 7 (a line only forgets which batch it was in), at most 1000 of each kind per
tick; `practice` is pretend orders from the owner's "Try it" that nobody ended, removed 3 hours after their last line. An announcement that is still pending is never deleted. `housekeeping` is the jobs that run once a day: `authCleanup` is `null` on every tick except the one that ran it, when it says how many expired sign-in sessions, old login-throttling rows and used or expired password-reset tokens it removed. Which tick runs it is decided in the database (`claim_housekeeping`, table `housekeeping_runs`), so two ticks or two servers never both run it and a restart does not repeat it; a failed run gives its claim back and the next tick tries again. The first tick after this release runs it at once (and clears whatever has built up since the cutover). The old `/api/auth/cleanup-expired-tokens` endpoint still works by hand but nothing needs to call it any more. Customer ordering is off by default per restaurant, so the timer can be set up before
anyone turns it on.

### Push notifications

Staff phones can be notified of a new order while the screen is closed (plan 10, phase 8b). The screen's own bell
and repeating alarm stay the main channel; push is the backup, and best effort (a phone in battery saver may get
it late or never).

- **Keys.** `deploy.sh` makes the server's VAPID key pair on the first deploy and keeps it in `app/.env`
  (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`). **Never replace or delete it afterwards**: every phone's subscription
  is tied to the public key, and each phone would have to turn notifications on again. Back `.env` up with the rest
  of the server's settings. Without keys, push is simply off.
- **Speed.** Announcements go out with the tick, so a notification can arrive up to a minute after the order.
- **Who hears what.** The owner's devices hear every new order (kitchen and bar) and batches; a kitchen login hears
  the kitchen, a bar login the bar. A waiter has no notification. The text says only "A new order for the kitchen":
  no dish, name or table.
- **Subscriptions** are in `push_subscriptions` (at most 5 per person; the oldest goes). A phone that was
  uninstalled or turned notifications off is forgotten the first time its push service answers 404 or 410.
- **Which services.** Only the browsers' own push services are accepted as an address (Google, Mozilla, Apple,
  Microsoft), so a signed-in user cannot make the server call any other address.
- **Check by hand.** `docker exec tohzawasho-db psql -U <user> <db> -c "select station, count(*), max(last_success_at) from push_subscriptions group by 1"`.

## Known limits

- Orders placed on Supabase after the final export are not carried over, hence the freeze.
- Storage files uploaded after the final copy are missed; run `copy-storage.mjs` again after a re-import.
