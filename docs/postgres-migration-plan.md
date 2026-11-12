# tohzawasho: Supabase → plain Postgres migration + stable QR codes

Status: plan only, nothing implemented. Written from a read of the current code.

## 1. Why this plan

- Goal A: run on one cheap VPS (DigitalOcean on student credit first, then Hostinger KVM 1) with plain Postgres instead of Supabase.
- Goal B: a printed table QR must never need reprinting because of a DB, ID, host or data change.

## 2. What the code uses today (measured)

| Area | Finding |
|---|---|
| Queries | 172 `.from()` calls in 24 files, 13 tables. Busiest: `user_profiles` (50), `business_information` (22), `orders` (21), `restaurant_tables` (14). No `.rpc()` calls. |
| Auth | 27 files. `getUser` x33, `signInWithPassword` x7, `signOut` x5, `updateUser` x4, `onAuthStateChange` x2, `getSession` x2. `auth.admin`: `createUser` x2, `deleteUser` x3, `getUserById` x2, `listUsers` x2, `updateUserById` x3. `middleware.ts` is 218 lines. Staff sign in by username (`user_profiles.username`). |
| FKs to `auth.users` | `business_information.user_id`, `password_reset_tokens.user_id`, `signup_requests.user_id` and `reviewed_by`, `user_profiles.id`. |
| Realtime | One hook, `lib/hooks/useOrderRealtime.ts` (`postgres_changes` on `orders`, filtered by `business_id`). One consumer: `app/owner-dashboard/order/page.tsx`. Events are delivered only because RLS lets the user see the rows. |
| Storage | `lib/supabase/storage.ts`, `app/api/info-setup/route.ts`, `app/api/upload-image/route.ts`, `lib/actions/business/actions.ts`. DB columns holding file URLs: `logo_url`, `cover_photo_url`, `menu_items.image_url`, `business_license_url`. |
| RLS | **No policies in `schema.sql` or `migrations/`.** They exist only in the live Supabase project. Must be exported before migrating (Phase 0). |
| Cache | `unstable_cache` with tags (`menu-{businessId}`, `table-{tableId}`). Works unchanged on a single self-hosted Node instance. |
| Cron | `app/api/reports` plus `CRON_SECRET`. Needs a host cron (or `pg_cron`) calling the route. |

## 3. How the QR works today, and why it breaks

`lib/actions/table/actions.ts` (`generateTableQRCode` L205, `generateTableQRCodeWithTemplate` L277):

```
menuUrl = `${NEXT_PUBLIC_APP_URL}/menu/${businessId}/${tableId}`
```

The QR encodes the full URL with two database primary keys and the host name. It also saves that URL into `restaurant_tables.qr_code_url`.

Things that invalidate a printed QR:

1. **Delete then recreate a table.** `deleteTable` hard-deletes the row (L173). The new row gets a new UUID, so the old QR returns "Table not found". Hard delete also fails or orphans history when `orders.table_id` still references the row.
2. **Any re-import or migration that does not preserve UUIDs.** This migration is exactly that risk.
3. **Changing `NEXT_PUBLIC_APP_URL`** (new domain, moving host). The host is baked into every QR.
4. **Deactivating a table** (`is_active=false`): the page 404s ("Table not found or inactive"). That is fine on purpose, but it must be reversible with the same QR.
5. `qr_code_url` is a stored copy of a derived value. It goes stale and is a second source of truth.
6. `businessId` in the URL is redundant (the table already belongs to one business) and exposes internal IDs.

## 4. QR redesign: a stable, opaque public token

Principle: the QR encodes only `APP_URL/t/{token}`. The token is a random string that belongs to the physical table and has no relationship to any primary key, table number or business data.

### 4.1 Schema

```sql
ALTER TABLE public.restaurant_tables
  ADD COLUMN public_token text;

-- backfill existing rows (12 hex chars, ~2.8e14 values)
UPDATE public.restaurant_tables
SET public_token = substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)
WHERE public_token IS NULL;

ALTER TABLE public.restaurant_tables
  ALTER COLUMN public_token SET NOT NULL,
  ALTER COLUMN public_token SET DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);

CREATE UNIQUE INDEX restaurant_tables_public_token_key
  ON public.restaurant_tables (public_token);
```

`qr_code_url` is deprecated: stop writing it, drop it later.

### 4.2 Routes

- **New:** `app/t/[token]/page.tsx`. Resolves token → `{business_id, table_id}` server-side, then renders the same `CustomerMenuClient`. Cache the lookup with tag `table-token-{token}`.
- **Legacy:** keep `app/menu/[businessId]/[tableId]/page.tsx`, but make it look up the table and `redirect()` to `/t/{token}`. Every QR already printed keeps working.
- Order creation must derive `business_id` and `table_id` from the token on the server, not trust IDs sent by the client. Audit `app/api/order/*` for this.

### 4.3 Behavior changes

| Change | Affects QR? |
|---|---|
| Rename table (`table_number`) | No |
| Edit business name, logo, menu, prices | No |
| Archive then reactivate a table | No (same token) |
| DB engine change, new UUIDs, restore from dump | No |
| Move server or host (DNS) | No, as long as the domain stays |
| Regenerate token (explicit "Replace QR" button) | Yes, on purpose (lost or abused sticker) |
| Change domain | Only if you drop the old domain. Keep the old domain redirecting to the new one. |

### 4.4 Table lifecycle

- Replace hard delete with **archive** (`is_active=false`). Archived tables keep their token, orders and QR. Reactivating restores the same QR.
- Allow true delete only when the table has no orders.
- The QR image is generated on demand from `APP_URL/t/{token}`. It is never stored, so it can always be regenerated identically.

### 4.5 Domain

- Use your own domain (not a Vercel or provider URL) and never change it. Set `NEXT_PUBLIC_APP_URL` once.
- Prefer a short path (`/t/…`) so the QR stays low density and easy to scan at small print sizes.

### 4.6 Ship order

**Do this first, on the current Supabase setup.** Reason: it removes the migration's biggest customer-visible risk, and it works independently of the database. Tokens are copied with the data, so later phases cannot break a printed QR.

## 5. Migration phases

Work on a branch (`postgres-migration`). Do the QR fix on its own branch off `main` first. Leave your uncommitted local changes alone.

### Phase 0: Prepare (0.5 day)
- Export the live schema: `pg_dump --schema-only` from Supabase. Capture RLS policies, triggers, functions, indexes, storage buckets and policies.
- Take a full data backup. Keep it offline.
- Decide stack: query layer (Drizzle recommended; Kysely is fine), auth approach (see Phase 3).
- Write down every table that depends on RLS for scoping.

### Phase 1: QR token (1 day), see section 4
Migration SQL, `/t/[token]` route, legacy redirect, archive instead of delete, "Replace QR" action, update `tableCard.tsx` and the template generator, server-side token → ids in order creation. Test: scan an old QR and a new QR; rename a table; archive and reactivate.

### Phase 2: Postgres foundation (0.5–1 day)
- Docker Compose: Postgres 16 + app (or Coolify). Postgres bound to localhost or the private network only.
- Least-privilege app DB role. Daily `pg_dump` to offsite storage. Test one restore.
- Create a `users` table replacing `auth.users`: `id uuid` (**preserve existing UUIDs**), `email`, `password_hash`, `created_at`, `updated_at`. Re-point the 5 FKs listed above to `users(id)`.

### Phase 3: Auth (2–3 days, highest risk)
- Supabase stores bcrypt hashes. Copy `auth.users.encrypted_password` into `users.password_hash` so nobody has to reset their password.
- Small custom layer is enough: `sessions` table, httpOnly secure cookie, bcrypt compare, login rate limiting. Password reset already has its own tables and OTP flow, so only the final "set password" step changes. (Auth.js or Better Auth are alternatives, but must accept existing bcrypt hashes and username login.)
- Replace: 33 `getUser` calls with one `getSession()` helper; `middleware.ts`; 7 sign-in sites (`app/api/auth/login/route.ts`, `app/(auth)/login/page.tsx`, `lib/auth/helpers.ts`, `lib/actions/employee/actions.ts`, profile actions/routes); `signOut`; `updateUser`; `onAuthStateChange` (2 uses).
- Map the 12 `auth.admin` calls to plain functions over `users` + `user_profiles` (create/delete/get/list/update user).
- Keep the staff username login working.

### Phase 4: Data layer (3–4 days)
- Add `lib/db` (pg Pool + Drizzle/Kysely). Replace `createSupabaseServerClient()` and `supabaseAdmin`.
- Convert in this order: business/menu/tables, orders/payments, analytics/reports, then `user_profiles` (50 calls).
- Nested selects like `business_information:business_id(...)` become joins.
- **Authorization:** with RLS gone, every user-context query must be explicitly scoped by the business ID taken from the session. Use the exported policies (Phase 0) as the checklist. Grep for every `.from()` on the user client that has no `.eq("business_id", …)`; those relied on RLS. This is the main security risk of the migration.
- Keep the same server-action signatures so UI code does not change.

### Phase 5: Realtime (1–2 days)
- Trigger on `orders` (`AFTER INSERT OR UPDATE`) calls `pg_notify('orders', json{business_id, id, event})`. Send ids only (NOTIFY payload limit is 8000 bytes).
- One shared `LISTEN` connection per Node process; `GET /api/order/stream` (SSE) filters events by the session's business ID.
- Rewrite `useOrderRealtime` with `EventSource`, keeping the same hook signature `({businessId, onInsert, onUpdate})` so `owner-dashboard/order/page.tsx` is unchanged. On reconnect, refetch orders to cover missed events.
- Reverse proxy must not buffer SSE (Caddy: `flush_interval -1`).

### Phase 6: Storage (1 day)
- Files go to a disk volume served by Caddy (or S3-compatible storage such as Backblaze B2). `business_license_url` documents must be private, served only through an authenticated route.
- Copy existing objects out of Supabase buckets, then rewrite the URL columns with SQL `replace()`.
- Replace `lib/supabase/storage.ts` and the 3 routes that call it.

### Phase 7: Staging rehearsal and cutover (2 days)
- Restore a fresh Supabase dump into the new Postgres, point a staging deploy at it, run the checklist below.
- Cutover: announce a short window, stop writes, final dump and restore, copy new storage objects, switch env and DNS (low TTL), smoke test.
- Rollback: keep the Supabase project untouched (read-only) for ~2 weeks.

### Phase 8: Later move to Hostinger (~1 hour)
`pg_dump` and restore, copy uploads, same Compose file, switch DNS. Possible because the QR token and domain are independent of the host.

## 6. Effort

About **2–3 weeks** of focused work, mostly Phases 3–5. This is longer than my first estimate because the RLS policies are not in the repo and must be reconstructed.

## 7. Verification checklist (before cutover)

- Login: owner, waiter, kitchen, super-admin, staff-by-username; wrong password; logout; session expiry.
- Password reset by email OTP; first-login password change.
- Signup request → approval flow; staff create/delete.
- Table create, rename, archive, reactivate; old QR and new QR both open the right menu; replaced token invalidates the old one.
- Customer order → appears live on `owner-dashboard/order` → status update → payment (pay-all and split) → analytics numbers match the old system.
- Cross-tenant check: user of business A cannot read or write business B's tables, orders, menu or uploads.
- Image upload and display (logo, cover, item image); license download requires login.
- Daily report job and email.
- Backup restore into a clean database works.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Missing RLS replacement leaks data across businesses | Export live policies, scope every query by session business ID, cross-tenant tests |
| Lost passwords | Copy bcrypt hashes, keep UUIDs |
| Missed realtime events | Refetch on SSE reconnect |
| Printed QRs break | Token column, legacy route redirect, never change domain |
| Data loss during cutover | Dump before and after, keep Supabase read-only 2 weeks, tested restore |

## 9. Progress notes (custom-auth branch)

Decision change: instead of rewriting 172 queries by hand, `lib/db/pgrest.ts` is a small
PostgREST/supabase-js style query builder over `pg`, and `lib/supabase/server.ts` now exports
it under the old names (`createSupabaseServerClient`, `supabaseAdmin`). Call sites are
unchanged. It supports plain selects, count/head, insert/update/upsert/delete, the filters in
use, order/limit/range/single/maybeSingle, and embedded selects (to-one and to-many, `!inner`,
dotted filters) resolved from foreign keys. Ambiguous relations throw; write those by hand
(`app/api/admin/restaurants/route.ts` was rewritten this way). Converting call sites to a typed
query layer (Drizzle/Kysely) can still be done one file at a time later.

Done: login/logout/me, middleware (Node runtime), AuthProvider, all `getUser`,
`auth.admin.*`, `signInWithPassword` and `updateUser` call sites (via the compat client), menu
tenancy guards, `business_id` filters on order/payment updates.

Open items:
- **RLS replacement.** Policies are still not exported from the live project. Menu category/item
  mutations now check ownership in code; remaining id-only lookups are listed in the audit
  (e.g. `menu_item_sizes` lookups by id when creating orders). Re-run the audit against the
  exported policies.
- **ON DELETE rules.** `schema.sql` shows no cascades but `deleteMenuCategory` says it relies on
  one. Export `pg_get_constraintdef` from the live DB and mirror it in `db/local/001_schema.sql`.
- **Login rate limiting** is not implemented yet.
- `daily-report` and analytics code query `order_items` and columns (`total_amount`,
  `gst_amount`) that are not in `schema.sql`; check them against the live schema.

### QR token work (done on `custom-auth`)

- QR now encodes `/t/<public_token>` (`app/t/[token]/page.tsx`). The token lookup is uncached, so
  replacing or archiving a QR takes effect at once. `/t` is a public route in `middleware.ts`.
- `/menu/<businessId>/<tableId>` is kept as a legacy URL and redirects (307) to the token URL, so
  already-printed QRs keep working. Caveat: a legacy QR cannot be revoked by "Replace QR", because
  its ids never change. Only reprinting with the token URL gives a revocable QR.
- `deleteTable` now archives (`archived_at` set, `is_active = false`; `db/local/004_table_archive.sql`).
  Orders and the token are kept; the archived table's QR returns 404. There is no reactivate UI yet.
- "Replace QR" (`replaceTableQR`) issues a new token behind an inline confirm in the QR dialog.
- Order creation is staff-only and already scoped to the signed-in business, so it needed no token
  lookup. The customer menu is read-only.
- Not done: reactivate UI for archived tables; unique `(business_id, table_number)` index among
  non-archived tables (checked in code only).

### Realtime (done on `custom-auth`)

- `db/local/005_order_notify.sql`: trigger on `orders` insert/update sends `pg_notify('order_changes', {op,id,business_id})`
  (ids only; NOTIFY is capped at 8000 bytes).
- `lib/realtime/orderChanges.ts`: one `LISTEN` connection per server process, reconnects with backoff,
  fetches the full row and fans out per business.
- `app/api/orders/stream/route.ts`: SSE, business taken from the session (owner or employer), 401 otherwise.
- `useOrderRealtime` now uses `EventSource` with the same signature. Events missed while disconnected are
  not replayed; the order page's background reconciliation covers that.
- Needs a long-lived Node process (the VPS), not serverless. Behind nginx, disable buffering for this path
  (the route already sends `X-Accel-Buffering: no`).

### File storage (done on `custom-auth`)

- `lib/storage/local.ts` implements `upload`, `getPublicUrl`, `remove` on local disk under `STORAGE_DIR`
  (default `./storage-data`, gitignored); `lib/db/pgrest.ts` `storage.from(bucket)` now returns it, so upload
  call sites are unchanged. Uploads never overwrite unless `upsert`; paths that would escape the root are refused.
- Files are served by `app/storage/v1/object/public/[...path]/route.ts` at the same URL shape Supabase used.
  Stored URLs are now relative (`/storage/v1/object/public/<bucket>/<path>`), so they survive a domain change.
  `/storage` is a public route in `middleware.ts`. Only jpg/png/webp/gif/pdf render inline; everything else is
  forced to download, with `nosniff`.
- The `business-licenses` bucket is no longer public: only a super-admin session can read it (404 otherwise).
- The three copies of `extractFilePathFromUrl` now share `extractStoragePath`, which understands relative,
  local and old Supabase URLs. `normalizeMenuImageUrl` rewrites old Supabase image URLs to the local path.
- `app/(auth)/information-setup/page.tsx` called the Supabase browser client directly (login would have broken
  for first-login owners); it now uses `/api/auth/me`, which also returns `phone_number`.

Migration steps still to do at cutover:
- Copy every object out of the Supabase buckets (`business-images`, `menu-items`, `business-licenses`) into
  `STORAGE_DIR/<bucket>/...`, keeping paths.
- Rewrite stored URLs: strip `https://<project>.supabase.co` from `logo_url`, `cover_photo_url`,
  `menu_items.image_url`, `business_license_url` (SQL `regexp_replace`).
- Back up `STORAGE_DIR` with the database. Then remove the `*.supabase.co` entries from `next.config.ts`,
  `lib/supabase/client.ts`, and the Supabase packages.
- Known gap: rejecting a signup fails locally with "Failed to delete user account" because the foreign keys have
  no `ON DELETE` rule; needs the live definitions (open item above).
