# Plan: audit and access logging for platform admins and restaurants

Status: **draft for review, revision 11 (2026-12-05). Nothing is implemented.**
Base: branch `feat/permissions-and-admin-roles` (it already merged `development`). The role and sign-in migrations were renumbered to 046 to 056 so they follow `development`'s 043 to 045; this one is `057`. Check the next free number again before merging.

### Changes since the first draft

**Revision 11**
- Delegation wiring for the new permissions is specified (section 8): `audit:view` and `platform:audit.view` are added to the `DELEGABLE` ceiling in `lib/auth/permissions.ts`, `access-log:view` and `platform:security-log.view` are deliberately left out, labels go in `permission-labels.ts` (the platform one worded for what it actually gives), and the existing "never delegable" test is extended. New test 9 and a phase 1 line.

**Revision 10**
- Wording made consistent with section 7: 5.3 and phase 5 say "per observed lockout end", not "once per lockout". The numerical reassurance about late concurrent attempts is removed: the 5 to 20 attempt limit does not bound requests already in flight, so the plan states only that extras are possible, one per late attempt, and never one per blocked request.

**Revision 9**
- `auth.login.blocked` deduplication is now described honestly: one event per *observed* lockout end, which is one per lockout when requests do not overlap. Requests already in flight when a lockout begins can still record attempts and move the lift time, so a few extra events are possible and bounded; each event carries `detail.until`. A persistent lockout id is named as the alternative if the extras ever matter (section 7, 5.3). New overlapping-request test.
- CSV export is encoded in one module, `lib/audit/csv.ts`: RFC 4180 quoting plus spreadsheet formula neutralization for every string cell, UTF-8 BOM, safe response headers, and its own test file (sections 7, 8, 9.2, test 8).

**Revision 8**
- `actor_label` now has a source: `getCurrentUserContext` gains a `label` (`username`, else the session email) from the profile select it already runs, so no extra query (section 7).
- Writers inside services receive the audit context as a required `audit: AuditContext` argument built by the action, so a caller cannot forget it (section 7, 5.5).
- Section 2 is corrected: permission history is already shown (last 8 changes, `RoleGrantsPanel` through `listGrantHistory`), which makes it a third reader of the legacy table; phase 6 waits for all three readers.
- Restaurant names in the feed come from a join to `business_information` at read time, with a placeholder for a deleted restaurant (section 9.1).
- Phase 2 lists test 7 with test 4.

**Revision 7**
- Every transaction classification was re-checked against the function bodies and the services they call, not only the actions file. `order.update` is transactional (`updateOrder` calls `editStaffOrder`, which locks the order), as are `account.password.change` (`changePassword`) and the station undo paths (`undoLineMoves` and `unserveLines`, through `undoStationTicket`). `setWaiterCallEnabled` is one query; `saveQrCardStyle`, `switchOrderTable` and `updateProfileData` are pgrest. Section 5.5, the 5.2 rows and phases 3 and 4 are corrected.
- The `AUDIT_LOG_UI_ENABLED` flag no longer breaks existing account history: with it off, the old page and its nav link stay and Activity is not found; with it on, the old route redirects and the nav item is swapped (9.1, 9.2, 9.4, test 7).
- Deduplication matches how the throttle works: `auth.login.blocked` is one event per lockout, identified by throttle kind, key and the moment the lockout lifts, not by a fixed clock bucket; `access.denied` is explicitly one row per fixed minute (section 7, 5.3).

**Revision 6**
- Section 9 is rewritten as a screen specification for the platform and restaurant admin pages: shared behaviour (URL state, paging, states, accessibility), the super admin and platform admin page, the owner and restaurant admin page, and the navigation changes. It is built from the existing admin pages and components.
- Two errors in the old section 9 are fixed: the owner nav item goes in the "Restaurant" group, not "next to Employees" (the page is called Staff), and times use the app's one time zone helper, not a per-restaurant zone.
- Navigation: delegated access would not have shown up. The restaurant admin sidebar is a static list and the super admin sidebar checks role defaults only; both now read effective permissions (9.4).
- The registry gets a UI group per action (section 7), phase 2 and the tests list the new files and checks (section 11, test 7).

**Revision 5**
- The "Tx" column is corrected against the code. Several paths marked Tx run through pgrest or a single `pool.query` and are not transactional today; new section 5.5 lists where each writer stands, and phases 3 and 4 say which get converted.
- Deduplication (blocked sign-ins, refusals) uses a deterministic `event_id` with the existing `ON CONFLICT` insert, so it needs no extra table or lock (section 7).
- `auth.login.blocked` is platform-only with no account lookup, which removes the post-response lookup from phase 5; owners see sign-in successes and failures only (sections 5.3 and 8).
- Smaller: the old view permissions are retired only after every reader has moved (phase 6); the coverage risk row names the behavioral test.

**Revision 4**
- Paging cursors preserve PostgreSQL microseconds independently of the existing JavaScript timestamp parser; the descending text-order example is corrected (section 8).
- Password failures get internal account context through an authentication helper refactor; blocked attempts use a separate bounded lookup after throttling, without password verification (section 5.3).
- Coverage tracks direct, service and legacy writers, with behavioral tests for transaction guarantees (section 11).
- Future writer migration keeps the legacy feed branches. Removing them requires a separate verified backfill and rollback-compatible cutover that preserves historical identity and retention (phase 6).

**Revision 3**
- `audit_log.event_id` now has `DEFAULT gen_random_uuid()`, so an in-transaction insert needs no extra argument; the replay path still supplies its own (section 4).
- The feed's paging order is stated: `(at, feed_id)` as a pair, with `feed_id` compared as text, so rows with equal timestamps come out in a stable but not chronological order (sections 4 and 8).
- Sign-in events say where their `business_id` comes from: the account the identifier resolved to, never anything submitted. Without it the owner's sign-in view could not work (section 5.3).
- This change list.

**Revision 2**
- Legacy actions are mapped by an explicit table (4.1), not by prefixing the stored name, so names stay in the dotted style.
- Audit visibility is an explicit viewer policy: super admin and owner see every registered audit event in their scope; restaurant admins are filtered per event; platform admins see a fixed list of three actions (decision 9, section 8).
- Audit and security categories are authorized separately; an audit grant never reveals security rows. Owners see sign-in events only for accounts that belong to their restaurant.
- IP and user agent exist only on `security` rows, enforced by a database CHECK (section 4, rule 3 in section 6).
- Best-effort logging is described as possibly lossy, with a versioned sanitized envelope, an `event_id` for idempotent replay, and money, account and platform changes required to use a transaction before their logging ships (decision 4, section 7).
- Pruning runs in bounded batches with backlog reporting and moves to phase 5; backups and stdout expiry are called out (section 10).
- The hash chain is no longer presented as tamper evidence (decision 7, section 13).
- New decision 8 in section 15: accept possible loss for routine history, or not.

## 1. Goal

1. Record **who did what, to what, and when** for every admin and restaurant action that changes something that matters: money, accounts, access, menu, tables, settings, and the exceptions in an order's life.
2. Record **who got in, who tried to, and who was refused** (sign-ins, failures, Google linking, password resets, permission refusals).
3. Let each role **read the part of the log that is theirs**, and nothing more: the super admin sees the platform and every restaurant, an owner sees their own restaurant, and a restaurant admin sees what the owner hands over.

"Access logs" is read two ways in the request, and this plan covers both: the log of access events (section 5, security events) and who is given access to read logs (section 8). If only one was meant, say so and the other can be dropped without touching the rest.

## 2. What exists today

| What | Where | Gap |
|---|---|---|
| `account_audit_log`: create, remove, role change, password reset, username change, invites | `db/local/048`, `052`, `054`; written by `audit()` in `lib/auth/accounts.ts` inside the change's transaction; read by `AccountHistory` (owner, `account-audit:view`) and `/super-admin-dashboard/account-history` (`platform:account-audit.view`) | Accounts only. The `action` column has a CHECK that three migrations already had to rewrite |
| `permission_audit_log`: who switched which permission on or off | `db/local/050`; written in `lib/auth/grants.ts` in the same transaction; read by `listGrantHistory` for `RoleGrantsPanel` (the owner's Settings and the platform Permissions page) | Only the last 8 changes, inside the permissions panel; no full history, no filters. Also a third reader of the legacy tables for phase 6 |
| `table_session_events`: what happened at a table session | `db/local/017`; `lib/sessions/service.ts` | An operational log the app itself reads (write-off record, rejoin logic). Not an audit trail: no staff names, no coordinates |
| `auth_attempts`: failed sign-ins for throttling | `db/local/010`; `lib/auth/rate-limit.ts` | Pruned after a day, keyed by IP and account; not a record anyone can read |
| `signup_requests.reviewed_by`, `payments`, `orders.updated_at` | base schema | Say who reviewed or that something changed, not what it was before |
| `console.log` / `console.error` | everywhere (emoji lines in the signup route, `[release]` line in `instrumentation.ts`) | Lost when the container restarts, no request id, not searchable by person |

Not logged at all today: payments recorded or edited, tax rate and payment QR changes, menu and table edits, QR replacement, settings, signup approval and rejection (beyond a user id), restaurant feature changes and suspension, sign-ins and failures, permission refusals, staff overrides on orders and tables.

## 3. Design decisions

1. **One new table, `audit_log`, for everything new. The existing tables stay; the two audit tables are read through a view.** Replacing them would break the rule in plan 14.9 (D29): a migration is an EXPAND step and the previous app version must keep running, which includes its writers. So: new table, a view (`audit_feed`) that unions it with the two older audit tables, and a separate, later clean-up PR if the old writers are ever moved over. `table_session_events` stays out; it is operational.
2. **Two categories in one table.** `audit` (a change was made) and `security` (an access event). They differ in retention and who may read them, not in shape.
3. **The audit row is written in the same transaction as the change** wherever the change already runs in one (`withTransaction`, as `audit()` does today). The change and its record then commit or roll back together, and a failed audit write stops the change. This is mandatory for money, accounts, permissions and platform decisions.
4. **Routine changes without a shared transaction use best-effort logging, with possible loss.** Menu and some settings code uses `lib/db/pgrest`, which cannot join a transaction. Schedule the sanitized event through `after()` only after the change succeeds. An INSERT failure emits the same sanitized envelope to stdout. Process termination before the callback or loss of container logs can leave no record; stdout is a recovery aid, not durable delivery. This is the proposed tradeoff for routine operations, not a completeness guarantee. Money, account and platform changes must be converted to `withTransaction` before their audit instrumentation ships. If loss becomes unacceptable for routine operations, convert those mutations too, or write a durable outbox inside their mutation transaction; a separate outbox write after the mutation would still have a loss window.
5. **No CHECK constraint on `action`.** The list lives in code (`lib/audit/events.ts`) and a test; a new event then needs no migration. This is the lesson from `048`, `052` and `054`.
6. **No foreign keys**, as in `account_audit_log`: the history must outlive the person, the restaurant and the row it describes. Labels (`actor_label`, `target_label`) are snapshots for the same reason.
7. **Append-only, enforced in the database.** A trigger refuses UPDATE, DELETE and TRUNCATE, except the retention job, which sets a transaction-local flag. This stops bugs and careless edits. It does not stop someone with full database access. A hash chain alone is also rewritable; tamper evidence needs independently trusted checkpoints or external immutable storage (out of scope, section 13).
8. **What gets logged is a list, not a firehose.** Routine service flow (an order created, a dish moved from preparing to ready) is already timestamped in its own tables and would be ten times the volume for little value. The log holds decisions, overrides, money, configuration and access. See 5.4.
9. **Audit visibility is an explicit viewer policy (section 8).** Page and security permissions gate access. Super admins can read all audit events and owners all audit events for their restaurant, regardless of the operational permission used to perform the action. Only restaurant-admin visibility uses per-event operational permissions, within an explicit event allowlist. Do not grant cross-scope operational permissions to make history visible.

## 4. Data model

`db/local/057_audit_log.sql`, safe to run again, new objects only:

```sql
CREATE TABLE IF NOT EXISTS public.audit_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,   -- storage identity; the feed pages by (at, feed_id)
  event_id      uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(), -- replay deduplication. Direct inserts take the default; the stdout envelope carries the id generated when it was created, and replay passes it back
  at            timestamptz NOT NULL DEFAULT now(), -- original event time, preserved on replay
  category      text NOT NULL CHECK (category IN ('audit','security')),
  action        text NOT NULL,                  -- 'menu.item.update'. No CHECK on purpose (decision 5)
  outcome       text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success','denied','failed')),
  actor_id      uuid,                           -- null: not signed in (a failed sign-in, a signup)
  actor_role    text,
  actor_label   text,                           -- username or email at the time
  business_id   uuid,                           -- null = platform level
  target_type   text,                           -- 'menu_item', 'table', 'payment', 'user', 'restaurant', ...
  target_id     text,
  target_label  text,                           -- 'Table 7', 'Momo', 'waiter1'
  changes       jsonb NOT NULL DEFAULT '{}',    -- { "price": { "from": 120, "to": 140 } }, allowlisted fields only
  detail        jsonb NOT NULL DEFAULT '{}',    -- anything else worth keeping, never secrets (section 6)
  request_id    text,                           -- ties rows from one request to the stdout log
  ip            text,                          -- security events only
  user_agent    text,                           -- security only; cut to 200 characters
  CHECK (category = 'security' OR (ip IS NULL AND user_agent IS NULL))
);
CREATE INDEX IF NOT EXISTS audit_log_business_idx ON public.audit_log (business_id, at DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_log_actor_idx    ON public.audit_log (actor_id, at DESC);
CREATE INDEX IF NOT EXISTS audit_log_platform_idx ON public.audit_log (at DESC, id DESC) WHERE business_id IS NULL;
CREATE INDEX IF NOT EXISTS audit_log_security_idx ON public.audit_log (category, at DESC) WHERE category = 'security';
-- Prune and the overdue check read the oldest rows of one category: (category, at) turns both into index range reads.
-- Measured at 2.5M rows: a 5,000-row batch 55-70 ms; the single OR query it replaced was a parallel seq scan, ~150 ms and growing.
-- (A target index was dropped: nothing queries by target, and it cost write time on every event.)
CREATE INDEX IF NOT EXISTS audit_log_category_at_idx ON public.audit_log (category, at);
```

- **Append-only trigger** `audit_log_append_only` (BEFORE UPDATE OR DELETE, and a statement trigger for TRUNCATE) raises `audit_log is append-only` unless `current_setting('app.audit_prune', true) = 'on'`.
- **`public.prune_audit_log(p_audit_months int, p_security_days int, p_limit int)`** sets that flag with `SET LOCAL`, deletes at most `p_limit` expired rows, returns how many. Validate positive retention and batch arguments; restore the prior flag before returning so later statements in the same transaction do not inherit the bypass. Called from the daily housekeeping job (section 10).
- **`public.audit_feed` view**: `audit_log` `UNION ALL` the older `account_audit_log` (explicit mapping below; role change goes into `changes`) `UNION ALL` `permission_audit_log` (`permission.grant` / `permission.revoke`, role and permission in `detail`). Columns are the same as `audit_log` plus `feed_id` text (`a:12`, `acct:<uuid>`, `perm:<uuid>`). Every screen reads the view, so history written today shows up with no backfill and the old writers are untouched. Legacy UUID ids cannot occupy the new bigint `id` column: expose NULL there and use `feed_id` for identity and cursors; legacy `event_id` is NULL. Legacy actor labels and network metadata are NULL when unavailable, rather than invented historical snapshots.
- Volume check: a busy restaurant is a few hundred rows a day at most with the list in 5.4. A plain table with these indexes is enough; partitioning is not needed until the table is in the tens of millions of rows.

### 4.1 Legacy event mapping

Use explicit SQL CASE mappings, mirrored by registry fixtures. Never derive canonical names by prefixing legacy action strings. All mapped actions must be registered before the feed ships.

| Source | Stored action | Canonical action | Category / visibility |
|---|---|---|---|
| `account_audit_log` | `create`, `remove` | `account.create`, `account.remove` | audit; account history |
| `account_audit_log` | `role_change`, `employer_change` | `account.role.change`, `account.employer.change` | audit; account history |
| `account_audit_log` | `password_reset`, `username_change` | `account.password.reset`, `account.username.change` | audit; account history |
| `account_audit_log` | `invite_create`, `invite_resend`, `invite_revoke` | `invite.create`, `invite.resend`, `invite.revoke` | audit; account history |
| `account_audit_log` | `recovery` | `auth.recovery` | security; super admin only |
| `permission_audit_log` | `granted = true / false` | `permission.grant` / `permission.revoke` | audit; permission history |

Account and permission history is visible to the super admin and, for restaurant-scoped rows, that restaurant's owner; never to either admin role. Recovery stays in the legacy table without network metadata and retains its existing indefinite retention. Unknown legacy actions fail closed in the feed and raise a coverage failure in tests; adding one requires updating this mapping and its registry fixture.

## 5. What is recorded

Action names are `domain.thing.verb`. "Tx" means written inside the change's transaction (decision 3); "after" means best effort (decision 4).

### 5.1 Platform (super admin and platform admin actions), `business_id` null unless it concerns one restaurant

| Action | Written by | Recorded | Tx |
|---|---|---|---|
| `signup.approve`, `signup.reject` | `app/api/admin/signup-requests/route.ts#POST` | request id, business name, rejection reason, whether the user was deleted | Tx; convert the database changes in phase 3, with email/file side effects after commit |
| `restaurant.features.update` | `lib/actions/admin/actions.ts#setRestaurantCustomerOrdering`, `app/api/admin/restaurants/route.ts#PATCH` | `changes` from/to for the feature flag; `business_id` = that restaurant | Tx after conversion (5.5): the action is one `pool.query` UPDATE, the PATCH route uses pgrest |
| `restaurant.suspend`, `restaurant.reinstate` | `app/api/admin/restaurants/route.ts#PATCH` | restaurant, reason if the screen has one | Tx after conversion (5.5): the route uses pgrest (profile update, then session delete); phase 3 |
| `account.*` (existing) | `lib/auth/accounts.ts#audit` | platform admin invited, removed, reset | unchanged |
| `permission.grant`, `permission.revoke` (existing) | `lib/auth/grants.ts` | role, permission | unchanged |
| `audit.export` | the CSV export (phase 2) | filters used, row count | Tx |

### 5.2 Restaurant: owner and restaurant admin (and platform staff acting on a restaurant)

| Action | Written by (`lib/actions/…`) | Recorded (`changes`) | Tx |
|---|---|---|---|
| `payment.record` | `payment/actions.ts#recordPayment` → `lib/orders/payment.ts` | amount, method, table or session, split | Tx |
| `payment.update`, `payment.participant.update` | `payment/actions.ts#updatePayment`, `#updatePaymentParticipant` | amount, method, status from → to | Tx |
| `payment.discount.apply`, `payment.refund` | billing work (#157-#159), **reserved now** so the new code writes them from day one | amount, reason | Tx |
| `settings.tax.update` | `settings/actions.ts#updateTaxSettings` | each rate, and the GST No, from → to | Tx (convert to `withTransaction` in phase 3) |
| `settings.payment-qr.update` | `#updatePaymentQr` | `{ changed: true }` only, never the image or number | Tx after conversion (5.5): pgrest today; phase 3 |
| `settings.stations.update`, `settings.waiter-call.update`, `settings.ordering.pause`, `settings.ordering.resume` | `#updateStationSettings`, `waiter-call/actions.ts#setWaiterCallEnabled`, `#setOrderingPaused` | from → to | `settings.stations.update`: Tx (already in `withTransaction`). The other three are one query each today (5.5): wrap in `withTransaction` in phase 4, then Tx; after until then |
| `menu.category.create/update/delete` | `menu/actions.ts`, `app/api/menu/categories/**` | name, order | after |
| `menu.item.create/update/delete` | `menu/actions.ts`, `app/api/menu/items/**` | name, price, sizes, category, hidden, available; image: `{ changed: true }` | after |
| `menu.setup.complete` | `#completeMenuSetup` | item count | after |
| `table.create/update/delete` | `table/actions.ts` | name, seats | after |
| `table.qr.replace` | `#replaceTableQR` | table. Worth its own entry: the printed QR stops working | Tx after conversion (5.5): pgrest today; phase 3 |
| `qr-card.style.update` | `qr-card/actions.ts#saveQrCardStyle` | `{ changed: true }` | after |
| `account.profile.update`, `account.password.change` | `profile/actions.ts#updateProfileData`, `#changePassword` | field names that changed, never values for password | `account.password.change`: Tx (`changePassword` already runs in `withTransaction`). `account.profile.update`: Tx after conversion (5.5): pgrest today; phase 3 |
| `account.*`, `permission.*`, `invite.*` (existing) | `lib/auth/accounts.ts`, `grants.ts` | unchanged | unchanged |
| `session.close`, `session.write-off` | `session/actions.ts#closeTable`, `#writeOffUnpaidTab` | table, amount written off, note | Tx |
| `session.guest.remove`, `session.phones.unblock`, `session.first-order.decide`, `session.large-order.decide`, `session.resume.decide`, `session.join.decide`, `session.next-group.seat`, `session.table.empty` | `session/actions.ts` | the decision (approved or declined), table | Tx |
| `order.update`, `order.table.switch`, `order.cancel`, `order.line.cancel` | `order/actions.ts#updateOrder`, `#switchOrderTable`, `session/actions.ts#cancelOrder`, `app/api/table-session/lines/[id]/cancel` | lines added and removed (counts and names), total from → to, table from → to | `order.update`: Tx (`editStaffOrder` locks the order in its transaction, so the row records the locked before and after). `order.cancel`, `order.line.cancel`: Tx (session service). `order.table.switch`: after until converted, then Tx; it moves a bill, so convert it in phase 4 (5.5) |
| `station.lines.undo`, `order.serve.undo` | `station/actions.ts#undoLines`, `#undoServe` | lines, table | Tx (5.5): `undoLineMoves` runs `undoStationTicket` once per order and `undoServe` runs `unserveLines`, each in its own transaction. One row per order moved, written inside it |
| `order.settle.serve` | `subscription/actions.ts#markServedToSettle` | lines, table | Tx: `serveToSettle`. Only for a bill from before a move to Basic, and only when a dish was not marked served |

### 5.3 Security and access events, `category = 'security'`

| Action | Where | Notes |
|---|---|---|
| `auth.login.success` | `app/api/auth/login/route.ts`, `lib/auth/google/handlers.ts` | method `password` or `google` in `detail` |
| `auth.login.failure` | same | reason: `invalid`, `password_off`, `pending`, `rejected`, `suspended`, `unverified_email`, `no_invite`. See the identifier rule in section 6 and the business scope rule below |
| `auth.login.blocked` | login route when `retryAfter > 0` | Platform-only (`business_id` NULL) and no account lookup. One event per observed lockout end (throttle kind, key and the moment it lifts; section 7): normally one per lockout, and requests in flight when it began can add a few more, each with `detail.until` showing the period. Never one per blocked attempt. `target_label` is the hash prefix of the key and `detail.throttle` says which limit (`login_ip` or `login_account`) |
| `auth.logout` | `app/api/auth/logout/route.ts` | |
| `auth.google.link` | `app/api/auth/google/link/route.ts` | There is no unlink in the code today; add `auth.google.unlink` if one is built |
| `auth.reauth.success`, `auth.reauth.failure` | `lib/auth/reauth.ts` | |
| `auth.password.reset-request`, `auth.password.reset` | `app/api/auth/forgot-password`, `reset-password` | request records the account only if it exists |
| `auth.invite.accept` | `lib/auth/invites.ts` (the accept transaction, around the `UPDATE user_invites SET status = 'accepted'`) | written in that transaction; pairs with the existing `invite.create/resend/revoke` |
| `auth.recovery` | `scripts/operator-recover.mjs` | already writes `account_audit_log` `recovery` (054); appears through the view |
| `access.denied` | `requirePermission` in `lib/auth/roles.ts`, on a refusal for a signed-in user | permission asked for. Deduplicated: one row per actor and permission per minute, through a deterministic `event_id` (section 7). Behind `AUDIT_DENIED_ENABLED`, because an old page that calls a guarded action on load could be noisy |

**Business scope of sign-in events.** The owner's sign-in view (section 8, point 4) requires server-resolved account context:

- For `auth.login.success` and `auth.login.failure`, resolve the account's owned business or `employer_business_id`. Platform accounts and accounts with no restaurant get NULL. No matching account means NULL business and a platform-only event; submitted business ids are never used.
- Refactor the password-check helper to provide a server-internal audit context (account id, trusted label, role and business id) for known accounts even when verification fails. The current `checkPassword()` discards that context on failure and its query does not fetch business ownership. Extend the lookup with the required profile/ownership fields, while keeping the existing public result and HTTP response semantics. Never include this internal context in HTTP responses. Pass only its explicitly allowed audit fields through the envelope sanitizer; password hashes must never enter audit envelopes or fallback payloads.
- Keep the dummy bcrypt comparison for unknown/passwordless accounts and the existing `password_off` disclosure rule. Logging must not introduce a known-account-only extra query or skip that comparison on the ordinary password-verification path. Test these control-flow properties; do not promise identical wall-clock timing.
- `auth.login.blocked` returns before password verification today, so there is no account row to reuse, and it does not look one up. Keep the throttle check first and preserve the 429 response. Write the event as platform-only with a hashed key (see its row above), once per observed lockout end (section 7). No bcrypt work, no extra query beyond the insert, and no scope to explain: an owner never sees it.
- Normalize identifiers using the same login rules. An IP lockout is one event however many identifiers hit it; do not imply every blocked attempt was recorded.
- Tests cover wrong-password attempts for known staff and owners, unknown identifiers and passwordless accounts, with tenant isolation, unchanged public responses and dummy comparison behavior. For blocked attempts: one platform-only row per lockout when requests do not overlap, a repeat while it lasts adds none, requests that were in flight when the lockout began and record afterwards add at most one extra row each (with a later `detail.until`) and never one per blocked request, a lockout that spans a clock-minute or quarter-hour boundary still gives one row, two lockouts of the same key with the first lifted in between give two, an IP lockout and an account lockout at once are distinct, no account lookup and no password verification, and the 429 response is unchanged.

### 5.4 Deliberately not logged

- Reads (menus, analytics, receipts, order boards). Exports of the log itself are the one exception. If you want sensitive reads logged (revenue analytics, receipts), it is a small addition per action; say which.
- Routine order flow: `order.create` from the order page, `updateItemStatus` advancing a dish, `advanceLines`, `serveTable`, guest basket and send, push subscriptions, waiter-call answers. They are already in their own tables with times. The overrides and reversals of those are logged (5.2).
- Guest (customer) actions. Guests are anonymous; `table_session_events` stays their record.
- Image uploads on their own (`app/api/upload-image`); the menu item or settings change that uses the image is the event.

### 5.5 Where each writer stands today (checked against each function's body and the service it calls, 2026-12-05)

| State | Paths | Consequence |
|---|---|---|
| Already in `withTransaction` | `payment/actions.ts` (`recordPayment` through `lib/orders/payment.ts`, `updatePayment`, `updatePaymentParticipant`); `session/actions.ts`, which delegates to `lib/sessions/service.ts`; `order/actions.ts#updateOrder` (through `editStaffOrder` in `lib/orders/service.ts`, which locks the order first); `profile/actions.ts#changePassword`; `settings/actions.ts#updateStationSettings`; `station/actions.ts#undoLines` and `#undoServe` (through `undoLineMoves` and `unserveLines`, one transaction per order); the account and grant writers | Write the audit row in that transaction (decision 3). Confirm per function when instrumenting. Note: the actions files read and prepare data through pgrest before calling the service; only the mutation inside the service counts |
| One statement on `pool.query` | `admin/actions.ts#setRestaurantCustomerOrdering`, `settings/actions.ts#setOrderingPaused`, `waiter-call/actions.ts#setWaiterCallEnabled` | Wrap in `withTransaction` (a few lines), then Tx |
| Through pgrest, cannot join a transaction | `settings/actions.ts#updateTaxSettings`, `#updatePaymentQr`; `table/actions.ts` (create, update, delete, `replaceTableQR`); `profile/actions.ts#updateProfileData`; `order/actions.ts#switchOrderTable`; `qr-card/actions.ts#saveQrCardStyle`; `app/api/admin/restaurants/route.ts#PATCH`; `app/api/admin/signup-requests/route.ts#POST`; `menu/actions.ts` and the menu routes | Money, account, access and platform decisions (tax, payment QR, QR replacement, profile update, suspend, features, signups) are converted in phase 3 before their logging ships. `switchOrderTable` moves a bill between tables and is converted in phase 4 (lock the order in a transaction, as `editStaffOrder` does). Menu, table edits and the QR card stay best effort |

A row marked Tx in 5.1 and 5.2 counts as Tx only once its path is in the first or second row of this table.

## 6. Data rules (what must never be written)

1. **Never**: passwords, hashes, OTPs, reset or invite tokens, session ids, Google tokens, the payment QR image or account number, licence files, guest names or coordinates. Build a single validated, sanitized envelope before either database delivery or stdout fallback. Per-action schemas allowlist `changes`, `detail`, target fields and label sources, including nested objects and arrays; reject unknown actions and drop unknown fields. Labels come from explicitly selected account/entity fields, never a raw request object or credential input. Free-text reasons and notes must be bounded and must not interpolate credentials. Both destinations accept only the sanitized envelope; validation failures log action/event id and a safe error code, never the raw payload. Tests inject secret keys at every nesting level and exercise the fallback path. Here “session ids” means authentication/session credentials; operational table-session UUIDs may be explicitly allowlisted for payment/session correlation.
2. **Failed sign-in identifier**: people paste passwords into the username box. Store `target_label` only when the identifier matches an existing account; otherwise store the first 8 hex characters of its **HMAC-SHA-256** (`lib/audit/hash.ts`, key `AUDIT_HASH_KEY`, or derived from `DATABASE_URL` when unset) and `detail.unknown = true`. A plain hash of a short value can be tested against guesses by anyone holding the table; the key is not in the data. Such rows are also written once per address, name and minute (`derivedEventId`), so one source cannot fill the table.
3. **IP and user agent** are personal data. Store them only on `security` rows; audit envelopes force both to NULL, enforced by a database CHECK. Only the super admin security view may return them. New security rows expire after 90 days through the bounded pruning job (section 10); backups and stdout need their own expiry rules.
4. **Platform staff identity toward restaurants**: an owner sees "Tho Zawa Sho team" for events whose `actor_role` is a platform role, not the platform admin's name.
5. **Size**: `changes` and `detail` are capped at 4 KB each; longer text is cut and marked `"truncated": true`.

## 7. How events are written

New module `lib/audit/`:

| File | Content |
|---|---|
| `events.ts` | The registry: every action name with its category, viewer policy, optional restaurant-admin `seeWith` permission, per-action envelope schemas, the UI group the filter and badge use (section 9), and the one-line description template the screens use (same idea as `describeEntry` in `components/employee/AccountHistory.tsx`, which this replaces) |
| `context.ts` | `auditContextFrom(guard)` is async: actor id, role and business from the successful guard, actor label from the user context, and request metadata from `await headers()`. **Label source:** `UserContext` in `lib/auth/business.ts` holds only `userId`, `role` and `businessId` today. Add `label` to it, taken from the profile select `getCurrentUserContext` already runs (add `username` to its columns) and the session user's email: `label = username ?? email`, the rule `label()` in `lib/auth/accounts.ts` uses. No extra query, and existing callers ignore the new field. It matters because staff emails are internal (`name@tzs.internal`) and would otherwise show in the log. Resolve context before opening the mutation transaction, without taking another connection inside it. Platform events take their subject business id from the authorized database target, since a platform guard has no business. Capture before scheduling to preserve the original context. The installed Next.js guide permits request APIs inside `after()` for route handlers and server actions, but not Server Components |
| `record.ts` | `recordAudit(client, ctx, event)` sanitizes then inserts using the caller's transaction. `recordAuditAfter(ctx, event)` creates and sanitizes the envelope before scheduling `after()`; on INSERT failure, logs `{ audit_write_failed: envelope }` through `fallbackLine`, which blanks `ip` and `userAgent` (review decision, phase 7: container logs rotate by size, so an address must not live there). The envelope includes schema version, event UUID, original timestamp, actor/business context and allowed payload. Never serialize the original event or arbitrary error objects |
| `diff.ts` | `diffChanges(before, after, fields)` returns only fields that actually changed, so "saved with no change" writes nothing |
| `csv.ts` | `toCsv(rows)`, the only place the export is encoded. RFC 4180 quoting (a cell containing a comma, double quote, CR or LF is quoted, quotes are doubled, rows end in CRLF); UTF-8 with a BOM so spreadsheets read non-Latin names; and **spreadsheet formula neutralization**: after each cell is built, any string cell whose first character is `=`, `+`, `-`, `@`, tab or carriage return gets a leading single quote so Excel, Sheets and LibreOffice read it as text. The rule applies to every string column, because actor and target labels, restaurant names, notes, `changes` values and the user agent are all user-controlled (an owner can name a dish `=HYPERLINK(...)`), including a description that begins with a hostile actor label. Numeric columns are written from numbers, never from strings, so a negative amount stays a number. Storage and the page keep the original text (the page escapes through React); only the file is altered. Response headers: `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment` with a fixed file name containing no user input, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` |
| `query.ts` | The read side (section 8) |

Call shape in an action that already has a transaction (example, payments):

```ts
const guard = await requirePermission("payment:record");
if (!guard.ok) return { success: false, error: guard.error };
const ctx = await auditContextFrom(guard);
...
await withTransaction(async (client) => {
  const payment = await insertPayment(client, ...);
  await recordAudit(client, ctx, {
    action: "payment.record",
    target: { type: "payment", id: payment.id, label: `Table ${table.name}` },
    changes: { amount: { from: null, to: payment.amount }, method: { from: null, to: payment.method } },
  });
});
```

**Writers inside services.** Several mutations run in a service, not in the action: `editStaffOrder` (`lib/orders/service.ts`), the session functions (`lib/sessions/service.ts`), `undoLineMoves` and `unserveLines`, and the payment service. The service owns the transaction, so it owns the audit write, but today these functions receive `businessId` and `userId`, not a guard or request headers. So:

- The action builds the context once, after its permission check and before calling the service: `const audit = await auditContextFrom(guard)`.
- Each service that writes an audit row takes a **required** `audit: AuditContext` argument, not an optional one, so TypeScript fails any caller that forgets it. Callers that are not user-driven (the tick, scripts) pass `systemAuditContext(reason)`, which records no actor and a fixed actor label.
- The service calls `recordAudit(client, audit, event)` inside its own transaction, using the locked before and after state it already has, and the action never writes a second row for the same change (the behavioral tests in section 11 assert exactly one).
- A service that moves several things in separate transactions (`undoLineMoves`, one per order) writes one row per transaction.

Request id: `proxy.ts` sets `x-request-id` on the forwarded request (always a fresh UUID from `newRequestId()`: an incoming `x-request-id` is ignored, because a client could otherwise choose the id stored on audit rows) and the same id goes on the response header. **Before writing this, read the current proxy and `NextResponse.next({ request: { headers } })` docs in `node_modules/next/dist/docs`** (AGENTS.md: this Next version differs from older ones).

Delivery failures abort transaction-backed mutations, including money, accounts, permissions and platform decisions. Best-effort routine writes can be lost. Authentication/security instrumentation must specify per-event transaction ownership: account-changing flows (reset, linking, invite acceptance) share the mutation transaction; observational failures/refusals use best effort without changing the authentication result.

A replay helper validates the versioned sanitized envelope again, preserves `event_id` and `at`, and inserts with `ON CONFLICT (event_id) DO NOTHING`. It skips events already past their retention cutoff. Replaying a retained fallback twice must produce one row. A security event replayed from a fallback line comes back without its address. This recovers only envelopes actually captured in retained logs; it does not close the crash window. Deploy the helper alongside the first best-effort writers.

**Deduplicated events.** Where an event must appear once, the writer derives `event_id` instead of generating it: the first 128 bits of a keyed HMAC-SHA-256 (`lib/audit/hash.ts`) over `action|part1|part2|...`, formatted as a UUID. `lib/audit/record.ts` exports it as `derivedEventId(action, parts)`, and these events insert with `ON CONFLICT (event_id) DO NOTHING`. The unique index that already exists for replay does the deduplication, with no extra table, lock or read, and it is safe across several app instances. The inputs are hashed into the id and never stored in clear. What goes into `parts` depends on the event, because the throttle and the refusal log do not share a clock:

- **`access.denied`: a fixed bucket, stated as such.** Parts are actor id, permission and the minute number (`floor(epoch / 60)`). It means "at most one row per actor and permission per fixed minute". A burst that crosses a minute boundary can give two rows; that is acceptable for a noise limiter.
- **`auth.login.blocked`: one event per observed lockout end, normally one per lockout.** The throttle (`retryAfterSeconds` in `lib/auth/rate-limit.ts`) is a rolling window: it locks when the last `max` attempts are all inside the window, and lifts when the oldest of them leaves it. A fixed clock bucket would split one lockout in two when it crosses a boundary, or merge two separate lockouts that fall in one bucket, so key on the lockout's lift time instead. `retryAfterSeconds` already computes `liftsAt` (oldest of the last `max` attempts plus the window); change it to return `{ seconds, kind, key, liftsAt }`. Once the throttle check has refused a request, the login route returns before `recordAttempt`, so for requests that do not overlap the last `max` attempts stop changing and `liftsAt` stays put until the lockout lifts; a new lockout after that has a different `liftsAt`. Parts are throttle kind, key and `liftsAt` in milliseconds. The kind is in the key so an IP lockout and an account lockout at the same moment are two events. When both apply, record the one the response reports (the larger retry); if the other later becomes the deciding one it is a different lockout and logs separately. **Not guaranteed under concurrency.** A request that passed the throttle check just before the lockout began can still fail password verification and call `recordAttempt` after it began. That attempt enters the last-`max` set, pushes the oldest out, and moves `liftsAt` later, so the same uninterrupted lockout can produce a second event with a later `liftsAt`. This is accepted and documented, not prevented: a stable lockout id would need a new column or table in the throttle path for a low-value event. Extras are possible but limited in kind: at most one per late attempt, only from requests that were already in flight when the limit was reached, and never one per blocked request. How many requests can be in flight at that moment depends on traffic and server concurrency, and the attempt limit (5 or 20 per 15 minutes) does not bound it, so the plan gives no numeric guarantee. Each event stores `detail.until` (the `liftsAt` it observed, ISO) so a reader sees overlapping periods as one lockout, and the event means "a lockout lasting until T was observed", not "a new lockout began". If the extras ever matter, the alternative is a `lockout_id` column on `auth_attempts`, set when the count first reaches `max` and carried by the attempts that follow it; the derived `event_id` would then use that id. Without overlapping requests the result is exactly one event per lockout, and a test pins it.

A test inserts each derived event twice and counts rows, and crosses the boundaries named in section 5.3.

## 8. Who can read what

New permissions in `lib/auth/permissions.ts` (and labels in `permission-labels.ts`):

| Permission | Default | Delegable |
|---|---|---|
| `platform:audit.view`, the platform Activity page, subject to the viewer policy below | super admin | to platform admin by the super admin (view only) |
| `platform:security-log.view`, platform-wide security events including IP and user agent | super admin | never |
| `audit:view`, the restaurant Activity page | restaurant owner | to restaurant admin by the owner |
| `access-log:view`, staff sign-in and failure events for this restaurant, without IP | restaurant owner | never |

`platform:account-audit.view` and `account-audit:view` stay, so the existing pages keep working until Activity replaces them; then they are retired only after every reader route has moved to the Activity pages (phase 6).

**Delegation wiring.** Delegation works only for permissions listed in the `DELEGABLE` ceiling in `lib/auth/permissions.ts` (a permission not listed there can never be granted, whatever is stored). So, alongside adding the four permissions to `PERMISSION_ROLES`:

- Add `"platform:audit.view": ["platform-admin"]` (from the super admin) and `"audit:view": ["restaurant-admin"]` (from the owner) to `DELEGABLE`. `canGrant` then applies its existing rules: the grantor must hold the delegate permission, manage the target's level, hold the permission itself (the super admin and the owner do by default), and the permission must be delegable to that role.
- **Do not** add `platform:security-log.view` or `access-log:view` to `DELEGABLE`. Leaving them out is what makes them "never delegable": the guard ignores a stored grant for anything outside the ceiling.
- Add both delegable permissions to `PERMISSION_LABELS` in `lib/auth/permission-labels.ts` (its `Record<DelegablePermission, PermissionLabel>` type makes a missing entry a compile error, and `RoleGrantsPanel` shows them automatically). Word them for what they give, not for their name:
  - `audit:view`: title "See the activity log", description "See who changed what in the restaurant: menu, tables, orders, payments you can already see, and settings that are not owner-only. Staff names are shown." Give it a `warning`, because it shows what staff did.
  - `platform:audit.view`: title "See signup and feature decisions", description "See the history of signup approvals and rejections and of restaurant feature changes. Not security events, and not who has been given access." The permission is called "audit view", but a platform admin sees only those three event types, so the label must not suggest the whole log.
- A restaurant admin who is granted `audit:view` still sees only events whose `seeWith` permission they hold, as section 8 says; the grant opens the page, not every event.
- Granting or revoking either permission is itself recorded by the existing `permission_audit_log` writer and appears in the feed as `permission.grant` or `permission.revoke`.

**What each role sees**

| Viewer | Sees | Never sees |
|---|---|---|
| Super admin | All events, all restaurants, with filters; security events with IP; can export CSV | n/a |
| Platform admin with `platform:audit.view` | Only `signup.approve`, `signup.reject`, and `restaurant.features.update`, at platform or restaurant scope | Security log, IPs, grant history of the super admin |
| Restaurant owner | All `audit` events for their restaurant (platform actions on it shown as "Tho Zawa Sho team"); staff sign-ins and failures, without IP | Other restaurants; IPs; the platform's own log |
| Restaurant admin with `audit:view` | Events whose `seeWith` permission they hold (menu, tables, orders, sessions, and payments if they hold `payment:history`) | Account and permission changes, tax and payment QR changes (owner-only permissions), security events |
| Waiter, kitchen, bar | Nothing. Optional, later: their own last sign-ins | Everything else |

**Enforcement is in the query and returned projection, not the screen.** `listAuditEvents(guard, filters)` in `lib/audit/query.ts`:

1. Resolve the authenticated role and current grants using the existing delegation flag and fail-closed behavior. Authorize each requested category separately: audit requires `audit:view` or `platform:audit.view`; security requires `access-log:view` or `platform:security-log.view`. An audit grant never enables security rows. Mixed requests use only authorized categories; reject an explicitly unauthorized category.
2. Restaurant roles always use `business_id = guard.businessId`; request filters cannot widen this. Super-admin scope defaults to all rows, optionally narrowed to platform-only or one restaurant. Platform admins use the same scope filters intersected with their explicit action allowlist. A restaurant filter means that restaurant only, not `business_id IS NULL OR ...`.
3. Apply the viewer policy: super admins see all registered audit actions; owners see all registered audit actions in their business, including platform-authored feature and suspension events. Platform admins see only the three actions listed above. Restaurant admins need `audit:view` plus an event marked restaurant-admin-visible and its `seeWith` permission via `canWith`; account, invite, permission, financial-settings and security events remain excluded. Operational permissions are not required for super-admin/owner audit visibility.
4. Security: super admins see all security events. Owners see only `auth.login.success` and `auth.login.failure` for accounts resolved server-side to their restaurant. Use the resolved account's business for failed attempts, never a submitted business id. Unknown accounts have NULL business and are platform-only, and so is `auth.login.blocked`. Other roles see none.
5. Omit `ip` and `user_agent` from all projections except an authorized super-admin security projection. Mask platform actor labels before returning restaurant results; also omit platform actor ids from those results and actor-filter choices. Apply the same policy to expanded details and CSV exports.
6. Page with a consistent descending `(at, feed_id)` order and matching cursor predicate (compare the pair, `(at, feed_id) < ($cursorAt, $cursorFeedId)`), 50 rows at a time, no OFFSET. `feed_id` is text, so rows with the same timestamp sort by its text value (`a:12` before `a:100` in descending order): the order is deterministic for a fixed set of rows, but within one timestamp it is not chronological. That is acceptable for the feed; if exact order inside a timestamp ever matters, add a numeric tie-break column to the view. Unknown registry actions are excluded by default.
7. Preserve the exact PostgreSQL timestamp in the cursor. The global timestamptz parser in `lib/db/index.ts` uses `new Date(v).toISOString()` and loses microseconds; do not build cursors from that parsed `at` value. Select an additional cursor timestamp as text, formatted in SQL as UTC with six fractional digits, and carry it unchanged through cursor encoding/decoding. Bind it back as `$cursorAt::timestamptz` and bind the feed id as text. Display times may keep the existing parser. For example, truncating `.123456` to `.123000` would skip an unseen `.123400` row; test this through the real application parser and serialized cursor, including legacy rows. Keep the exact-text conversion local to the audit query rather than changing timestamp parsing across the app. Pagination is a live feed: concurrent commits or delayed replay can introduce rows ahead of an existing cursor, so refresh is needed to see those; this is not a snapshot-complete export guarantee.

Server action `lib/actions/audit/actions.ts#getActivity` uses the appropriate category permission guards above and is added to `lib/auth/entry-points.ts`. CSV export reuses this query policy, is super-admin-only, and is encoded only by `lib/audit/csv.ts` (section 7), never by the caller. Commit `audit.export` before returning the file; the event means an export was prepared, not proof that the client received it.

## 9. Screens

Built the way the existing admin pages are: server-rendered, state in the URL, no client store. The model is [account-history/page.tsx](../../app/super-admin-dashboard/account-history/page.tsx) (a GET filter form, a `divide-y` list of sentences, Newer/Older links) and the owner Transactions page (`PageShell`, `PageHeader`, query parsing in `lib/utils/transactions-query.ts`). Reuse `ui/tabs`, `ui/badge`, `dashboard-loading` and `dashboard-error` rather than adding components.

### 9.1 Behaviour both pages share

- **URL is the state**: `?tab=&where=&by=&group=&from=&to=&outcome=&cursor=`. A parser in `lib/audit/activity-query.ts` (same shape as `transactions-query.ts`) validates every value on the server. Unknown values are ignored. A restaurant or staff id outside the viewer's scope is dropped, not reported, so the page never confirms that another restaurant exists. Links are shareable and the browser's back button works.
- **Filters** are a GET form with a label on every field, a "Clear filters" link, and a removable chip per active filter (each chip is a link without that one parameter). Default range is the last 30 days.
- **Paging**: 50 rows, an "Older" link carrying the opaque cursor from section 8 (point 7), and "Back to newest". Keyset paging cannot offer "Newer", so the old page-number links go; the browser's back button covers it.
- **A row** is one sentence from a pure `describe(event)` function in `lib/audit/describe.ts` (one template per registry action, shared by the page, the CSV and the tests), then a meta line: who, where, a group badge, and `<time dateTime>`. "Kinley raised Momo from Nu 120 to Nu 140", never `menu.item.update`. Expanding a row (`<details>`, no JavaScript) shows `changes` as a before → after list, the allowed `detail` facts and the request id. It never prints raw JSON or any field outside the registry allowlist. **Restaurant name** (super admin and platform admin pages): `audit_log` keeps only `business_id`, with no foreign key and no name column by design, so the query joins `business_information` at read time, as `listPlatformAccountHistory` does today. A row whose restaurant no longer exists shows "Deleted restaurant" and the first 8 characters of its id, so the history stays readable and attributable.
- **Formatting**: money with the helper the Transactions page uses, times with `lib/utils/timezone.ts` (the app's one `APP_TIME_ZONE`). Not the `when()` helper in `AccountHistory.tsx`, which formats in the server's locale.
- **States**: `loading.tsx` with the existing skeleton; an error panel that says "Could not load activity" and nothing about the cause; two empty messages, "Nothing has been recorded yet" and "Nothing matches these filters" (with Clear filters).
- **Accessibility**: result and group badges carry text, not only colour; filter controls are labelled and keyboard operable; the expand control is a native `<details>`.
- **Hide and enforce**: the UI hides what the server would refuse (a tab, a filter option, the export button), and `getActivity` refuses it again (section 8). A hand-edited URL for a hidden tab falls back to the permitted default.
- **Flag**: `AUDIT_LOG_UI_ENABLED` decides which of two worlds the admin sees, and the existing account history keeps working in both. Off: the Activity routes call `notFound()` (no redirect that hints they exist), their nav items are absent, and the current account-history page and nav link stay exactly as they are. On: Activity is available, the old route redirects to it and the nav item is swapped (9.2 and 9.4). The flag is evaluated on the server (see 9.4).

**Event groups** (a `group` field on each registry action, so the filter, the badge and the CSV column cannot drift apart):

| Group | Covers |
|---|---|
| Money | `payment.*` |
| Menu | `menu.*` |
| Tables and QR | `table.*`, `qr-card.*` |
| Settings | `settings.*` |
| Accounts and access | `account.*`, `invite.*`, `permission.*` |
| Orders and service | `session.*`, `order.*`, `station.*` |
| Platform decisions | `signup.*`, `restaurant.*`, `audit.*` |

Security events are not a group; they live on their own tab.

### 9.2 Super admin and platform admin: `/super-admin-dashboard/activity`

Replaces `account-history` only when `AUDIT_LOG_UI_ENABLED` is on: then the old route redirects here and its nav item becomes Activity. While the flag is off the old page and link stay and this route is not found.

- **Tabs**: "Activity" and "Sign-ins and refusals". The second is hidden (not greyed out) for anyone without `platform:security-log.view`.
- **Filters**: Where (all, the platform itself, or one restaurant; a plain select as today, a searchable list later if there are hundreds), Done by (anyone, platform team, restaurant staff), What (the groups above), date range, and on the security tab a Result filter.
- **Rows**: as in 9.1, with the restaurant name shown. The expanded row also shows, for the super admin only, event id, actor role, IP and device.
- **Export CSV** (super admin only): a confirm step says the export is itself recorded (`audit.export`); a date range is required; at most 10,000 rows, with a notice when the cap is hit. The CSV uses the same query and projection as the page, and is encoded by `lib/audit/csv.ts`, which neutralizes spreadsheet formulas in every text cell.
- **Security tab**: a table (`ui/table`) of time, result (success, failed, blocked, refused), account or "unknown account", IP, device and reason. Result badges carry text.
- **Platform admin** holding `platform:audit.view`: the same page limited to the three events they may see (section 8), no security tab, no export button, no IP, and the Where and What options narrowed to match.

### 9.3 Owner and restaurant admin: `/owner-dashboard/activity`

- **Header**: `PageHeader` titled "Activity", description "What changed in your restaurant, and who did it".
- **Tabs**: "Changes" and "Sign-ins". Sign-ins appears only for `access-log:view` (the owner), lists successes and failures of this restaurant's accounts, and never shows IP or device.
- **Filters**: Who (this restaurant's accounts, plus "Tho Zawa Sho team"; the platform admin's name and id never appear in the list), What (only the groups the viewer may see), date range. Collapsed behind a "Filters" button on small screens.
- **Layout**: stacked rows on every width, no wide table. Owners use phones, and the existing account history list already works that way.
- **Restaurant admin** with `audit:view`: the same page, with What limited to the groups they hold `seeWith` for, no Accounts and access group, no Sign-ins tab.
- **Entry points**: the Staff page keeps its "Recent changes" list and gets a "See all activity" link (preset `group=accounts`). Phase 4 adds a "History" link on the tax, payment QR and QR pages, each a plain link with a preset group filter.

### 9.4 Navigation changes

- **Owner sidebar**: add `activity` to `OwnerPageKey` and `OWNER_PAGES` in [lib/owner/pages.ts](../../lib/owner/pages.ts) (title "Activity", icon `History`) and to the "Restaurant" group of `OWNER_NAV_GROUPS`, after Settings. Breadcrumb and page title follow from `ownerPageTitle` with no extra work. It is not placed beside Staff: it is not a daily page.
- **Restaurant admin sidebar**: `ADMIN_NAV_GROUPS` is a static list, and Activity is delegable, so add `adminNavGroups(permissions)` next to `staffNavGroups` and have `app-sidebar.tsx` load the effective permissions for admins the way it already does for staff. The page itself calls `requirePagePermission("audit:view")`; an admin who is refused lands on Orders, as today.
- **Super admin sidebar**: when the flag is on, replace "Account history" with "Activity" (`needs: "platform:audit.view"`); when it is off, keep "Account history" as it is. The sidebar is a client component and cannot read a server-only env flag, so the super admin layout evaluates the flag on the server and passes a boolean prop. The sidebar filters with `can(profile?.role, item.needs)`, which looks at role defaults only, so a platform admin who was granted the permission would not see the link. Filter on `profile.permissions` (falling back to `can`, as `useCan` in `AuthProvider.tsx` does). This is a display bug, not a security one: the page guard would still let them in.
- `lib/auth/entry-points.ts` lists actions and routes, not pages, so the new pages need no entry there; `getActivity` does (section 8).

## 10. Retention and operations

| Data | Kept | Why |
|---|---|---|
| `audit` events | 24 months | Disputes about money and menu changes rarely go back further. **Confirm with whoever handles your tax and record-keeping duties.** The `payments` table itself is never pruned |
| New `audit_log` security events | 90 days | May contain IPs; legacy recovery is the exception below |
| `account_audit_log`, `permission_audit_log` | not pruned (as today) | Low volume, already the record for who has access |

- Pruning runs in `lib/jobs/housekeeping.ts` as a new job `audit_prune`, claimed with `claim_housekeeping('audit_prune', '24 hours')`, up to 5,000 rows per batch in separate transactions. Continue batches within a bounded tick budget (initially 5 seconds, checked between batches). If expired rows remain when the budget is exhausted, give back the claim so the next tick continues; give back on failure too. The daily claim stays held only after the backlog is drained. Expose deleted count, remaining-backlog indicator and oldest expired timestamp in `TickResult` and structured job logs; flag a backlog persisting across daily runs. This is a batch size, not a platform-wide daily deletion ceiling.
- **Backups** already include the table, but live-table pruning does not delete backup copies. Document backup expiry and ensure restores run overdue pruning before exposing the feed. Do not claim a global 90-day erasure guarantee without matching backup expiry.
- **stdout logs**: a small `lib/log.ts` writing one JSON line per event (`level`, `msg`, `requestId`, `actorId`, `businessId`) replaces the emoji `console.log` lines in the routes touched by this work. Container logs are a best-effort recovery aid. Configure and verify rotation/expiry before enabling security fallback logs (at most 90 days); never log network metadata for audit events. Logs can disappear earlier, so their availability is not guaranteed.

## 11. Testing

All follow the existing patterns (`vitest`, and `npm run test:db` for the Docker Postgres ones).

1. **`audit-events.test.ts`** (pure): every registry action has a category, an explicit viewer policy, a valid optional restaurant-admin `seeWith`, a description template, and an envelope schema; names are unique and lowercase dotted; the two reserved billing names exist; fixtures cover every legacy CHECK action and both permission grant outcomes with canonical action, category and visibility.
2. **`audit-redact.test.ts`** (pure): secret-looking keys never survive; unknown fields are dropped; `diffChanges` returns nothing when nothing changed; oversized values are cut without invalid JSON. Exercise nested `changes`/`detail`, labels, rejected envelopes and stdout fallback; verify only the same sanitized envelope reaches either destination and audit network metadata is NULL.
3. **`audit-log-db.test.ts`** (DB): UPDATE, DELETE and TRUNCATE are refused; the prune function can delete and only old rows; an audit row rolls back with its transaction (change fails → no row, audit insert fails → no change); the view returns old and new rows with compatible columns and every legacy mapping. Replay is idempotent, preserves timestamp/context and skips expired events. The database rejects network metadata on audit rows. Pruning restores its bypass flag; a backlog over 5,000 rows continues across batches/ticks and never deletes unexpired records.
4. **`audit-access-db.test.ts`** (DB): owner A cannot read restaurant B's events by any filter; an admin without the grant gets nothing and with it gets only events whose `seeWith` they hold; IP is absent for everyone but the super admin; platform names are masked for owners; paging neither skips nor repeats existing rows with equal timestamps or differing microseconds in the same millisecond across all three sources. Round-trip cursors through the real database parser and serialization, with more than 50 fixtures crossing a page boundary; separately document/test live-feed behavior for delayed inserts. Also assert that super admins see restaurant payment/menu events, owners see platform-authored restaurant changes, platform admins see only their explicit allowlist, an audit grant alone cannot reveal security events, and owner security feeds exclude unknown accounts and other restaurants. Exercise direct requests, expanded data, filters and CSV; delegation disabled means stored grants have no effect.
5. **`audit-coverage.test.ts`** (the ratchet, modelled on `entry-points.test.ts`): `lib/audit/coverage.ts` lists **every id in `ENTRY_POLICIES`** as `audited`, `read-only`, `exempt` (with a reason), or `todo`. Each audited entry names its canonical events, writer kind (`direct`, `service`, or `legacy`), and an explicit `file#function` path to the writer. Service mappings follow named calls from the entry point to the transaction-owning service; legacy mappings recognize `lib/auth/accounts.ts#audit` and the permission-audit inserts in `grants.ts`, with canonical names from section 4.1. Do not require a wrapper to write a second audit row merely to satisfy the scanner. Validate each named call edge and writer target, reject stale or missing mappings, and ratchet the set of `todo` ids so a new todo cannot replace a completed one unnoticed. Static checks for SQL and pgrest mutation calls on read-only entries are warning signs to resolve, not proof that helpers are read-only. This is a structural coverage check, not a proof that logging executes or shares a transaction.
6. **Behavioral writer coverage**: exercise public entry points that delegate to payment/account/permission services. Assert one intended event per successful mutation in `audit_feed` (including legacy writers), no duplicate from wrappers, rollback of the event when the mutation fails, and rollback of the mutation when its audit insert fails. Repeat relevant failure tests for each transaction-owning service converted in phases 3 and 4; do not infer transaction ownership from source matching. Add the authentication context and blocked-attempt tests listed in section 5.3.
7. **Screens and navigation** (`audit-ui.test.ts`, pure and page-level): `parseActivityQuery` drops unknown, foreign-scope and malformed values and bounds the date range; `describe()` renders a fixture for every registry action without throwing and never prints an id or raw JSON; `adminNavGroups` includes Activity only with `audit:view`; the super admin sidebar shows Activity to a platform admin who was granted `platform:audit.view`. Both flag states: off, the old account-history page and link are unchanged and both Activity routes call `notFound()`; on, the old route redirects and the nav shows Activity in its place. A hand-edited `tab=security` for a viewer without the permission returns the default tab.
8. **`audit-csv.test.ts`** (pure): fixtures for string cells beginning with `=`, `+`, `-`, `@`, tab and carriage return (each comes out with a leading `'`), including a description that starts with a hostile actor label, a hostile restaurant name, a `changes` value and a user agent; cells containing commas, double quotes, CR, LF and CRLF survive a round trip through a standard CSV parser unchanged apart from the neutralizing quote; non-Latin text survives with the BOM; numeric columns stay unquoted numbers (a negative amount is not prefixed); the header row is fixed; the response headers are as specified and the file name has no user input; and the export applies the same projection as the page (no field the page would hide).
9. **Delegation wiring** (extends `__tests__/permissions.test.ts` and `__tests__/delegation.test.ts`): `audit:view` and `platform:audit.view` are delegable only to `restaurant-admin` and `platform-admin` respectively, and `canGrant` accepts the owner and the super admin but refuses a restaurant admin, a platform admin and staff as grantors; `access-log:view` and `platform:security-log.view` are not in `DELEGABLE`, a stored grant for either is ignored by `canWith`, and the existing "never makes an admin-management, delegation or platform-only permission delegable" test names both; every new delegable permission has a label, the platform label does not claim access to security events, and the restaurant label carries a warning; with `DELEGATED_PERMISSIONS_ENABLED` off, a stored grant of either has no effect; the scope check holds (`audit:view` and `access-log:view` are business permissions, the two platform ones are platform permissions, and the existing scope test passes).

## 12. Phases

Each phase ships on its own and leaves the app working.

**Phase 1: foundation, no visible change.**
- `db/local/057_audit_log.sql` (table, trigger, indexes, prune function, `audit_feed` view).
- `lib/audit/{events,envelope,request-id,context,record,diff,query}.ts` (`envelope.ts` holds the sanitizing builder both write paths share; `request-id.ts` is the pure id rule `proxy.ts` and `context.ts` use), explicit legacy mappings, envelope validation, `proxy.ts` request id. `getCurrentUserContext` gains an optional `label` (username, else email) so a record can name the actor without another query.
- Permissions and labels from section 8; `lib/audit/coverage.ts` and its test with everything `todo`; tests 1, 2, 3, 4 (the read side is in this phase, so its tests are too) and 9. Permissions include the `DELEGABLE` entries and labels from the delegation wiring paragraph in section 8.
- Done when: the migration applies twice, the old app version runs against the new schema, tests green.

**Phase 2: viewers on the history that already exists. (Implemented; date filters are calendar days in `APP_TIME_ZONE`, not UTC.)**
- `lib/actions/audit/actions.ts#getPlatformActivity` and `#getRestaurantActivity` (two actions, one per permission, so each entry-point entry names exactly one permission; they replace the single `getActivity` described in section 8), `lib/audit/{activity-query,describe,csv,policy,query-cursor,people,viewer,export,flag}.ts` (`policy.ts` and `query-cursor.ts` are the pure parts of the read side, split out so the URL parser needs no database), the export as `POST /api/admin/activity/export` (a POST so a link or prefetch cannot trigger a recorded export; it checks the `super-admin` role itself, because a delegated platform admin also holds `platform:audit.view`), the two Activity pages with their loading, error and empty states (section 9), filters, paging with lossless cursors, CSV export with its fail-closed `audit.export` write, owner "See all activity" link, `AUDIT_LOG_UI_ENABLED`, and the three navigation changes in 9.4 (owner key, `adminNavGroups`, super admin sidebar on effective permissions).
- Immediately shows account, invite and permission history through the view, so the screens are testable before anything new is written. Tests 4, 7 and 8.
- Done when: an owner sees their restaurant's account history on the new page, another restaurant's owner sees none of it.

**Phase 3: money and platform decisions (fail-closed).**
- `payment.*` (already transactional), `settings.tax.update` and `settings.payment-qr.update`, `table.qr.replace`, `account.profile.update` (the password change is already transactional), `signup.*`, `restaurant.features.update` and `restaurant.suspend/reinstate`. Move every pgrest or single-statement path in the 5.5 table for these onto `withTransaction` first (tax, payment QR, QR replacement, profile update, the restaurants PATCH route, signups, `setRestaurantCustomerOrdering`). Do not keep signup decisions on the best-effort path. External email/file side effects run after commit with explicit failure handling.
- Coverage entries move from `todo` to `audited`. Billing issues #157-#159 get a line: write `payment.discount.apply` and `payment.refund` through `recordAudit`.
- Implemented: every path above now runs in one `withTransaction` with its `recordAudit` (a record that cannot be written stops the change); emails, licence-file deletion and `destroyOtherSessions` run after the commit. New services: `lib/business/profile-update.ts#saveProfile` (shared by the profile action and route) and `lib/auth/own-password.ts#changeOwnPassword`. Also audited here: `payment.update` and `payment.participant.update` (corrections to a recorded payment, names of changed fields only). `__tests__/audit-writers-db.test.ts` covers commit/rollback, "no change, no event" and no secrets in the record; `payment-db.test.ts` covers `payment.record`.

**Phase 4: restaurant operations (best effort unless noted).**
- Menu, tables, QR card, stations, ordering pause, waiter call. Already in `withTransaction` (5.5), so they write their audit row in it: the session overrides, `order.update` (using the state `editStaffOrder` locks), `station.lines.undo` and `order.serve.undo`. Move onto a transaction first: `order.table.switch` (it moves a bill; lock the order as `editStaffOrder` does), `setOrderingPaused` and `setWaiterCallEnabled`. Menu, table and QR card edits stay best effort. Ship the validated replay helper and verify fallback deduplication; document the possible-loss boundary for routine best-effort events.
- The `todo` list in the coverage test reaches empty for everything except authentication flows.
- Implemented: the settings switches (`updateStationSettings`, `setOrderingPaused`, `setWaiterCallEnabled`), `switchOrderTable` (now one transaction that locks the bill; a savepoint answers the group-ordering conflict in plain words), `editStaffOrder` (`order.update`, written from the locked before and after; a note-only edit is not an event), the table-session decisions (`lib/sessions/staff-audit.ts#recordTableEvent`, called beside each `table_session_events` row, owner answers only), the two undos (`recordLineChange`) and `cancelPendingLine` are all written in the change's own transaction and take a REQUIRED `audit` argument. Menu, table create/update/delete and the QR card use `recordAuditAfter`. The coverage ratchet now accepts a writer chain (`a#f>b#g`) so a route can name the action it delegates to.
- Deviations: the guest/captain line cancel route (`table-session/lines/[id]/cancel`) is `exempt` (a customer capability, 5.4); `order.line.cancel` is written by the staff-side `cancelPendingLine`, which has no production caller yet. `table.create/update` record `name` and `active` (a table has no seat count in the schema). No operator replay script is shipped: `replayAuditEnvelope` is tested, but running it needs a TypeScript runtime that `scripts/` does not have (see phase 6 runbook).

**Phase 5: security and access events.**
- Refactor the internal password-verification context and write `auth.login.blocked` as a platform-only event with a derived `event_id` per observed lockout end (section 7, no account lookup); change `retryAfterSeconds` to return the lockout's kind, key and lift time, and pin with a test that the login route records no attempt once the throttle check has refused a request, and cover the overlapping-request case. Instrument sign-in, Google, reauth, password reset, invite acceptance, `auth.login.blocked`, then `access.denied` behind `AUDIT_DENIED_ENABLED`; include the authentication behavior tests before enabling these writers.
- Security tab for the owner (`access-log:view`) and the super admin. Ship `audit_prune` with bounded continuation and backlog reporting, and verify stdout expiry before enabling security writers; 90-day pruning must not wait for phase 6.
- Done when: a wrong password produces a failure row naming the account only when it exists, and a password typed in the username box is never stored.
- Implemented: `lib/audit/security.ts` holds the shared helpers (context with IP and user agent, `identifierHash`, `recordLoginSuccess/Failure/Blocked`, `recordLogout`, `recordReauth`, `recordPasswordResetRequest`, `noteAccessDenied`). `checkPassword` now returns the matched account's audit subject from the same query (no extra lookup). Sign-in, logout, forgot-password, Google callback sign-in and reauth, and password reauth write best-effort rows after the response. Writers that change an account write in their own transaction: password reset (`PasswordResetService.resetPassword` is now one transaction: lock token, re-check the account, change the hash, spend the tokens, `auth.password.reset`; sessions end after the commit), Google link (`linkIdentity`, `auth.google.link`) and invite acceptance (`auth.invite.accept`, in the accept transaction). `access.denied` is written from `requirePermission` for signed-in refusals only, behind `AUDIT_DENIED_ENABLED`, one row per person and permission per minute. `audit_prune` runs daily in `runDailyHousekeeping` in bounded batches (5000 rows, 5 s budget), gives the day's claim back while a backlog remains, and logs deleted/backlog/overdue as one JSON line. The Security tab and CSV export shipped with phase 2. The coverage `todo` list is now empty (`BASELINE_TODO = []`).
- Deviations: `retryAfterSeconds` keeps its number return; a new `lockoutOf(kind, key)` returns kind, key and lift time and the wrapper calls it. The two login throttles report the longer lockout as the one `auth.login.blocked` row. `loginAction`, `forgotPasswordAction` and `resetPasswordAction` are `exempt` as thin proxies of the audited routes. `auth.recovery` stays written by the legacy `account_audit_log` writer (already in the same transaction as the recovery). Google flow failures that identify nobody (denied, expired, token refused) are not recorded. The backlog give-back path through `runDailyHousekeeping` is not covered by a test (it needs more than 5000 rows); `pruneAuditLog` itself is.

**Phase 6: retention and tidy-up.**
- Verify retention continuation and backup/restore procedures; `lib/log.ts` replaces remaining emoji logs in touched routes; coverage test enforces `todo = 0`. Pruning already ships in phase 5.
- Implemented: `lib/log.ts` (one JSON line: `level`, `msg`, `requestId`, `actorId`, `businessId`; drops addresses, user agents, e-mail addresses and anything typed into a form by key name) now carries the lines of the sign-in, sign-out, forgot-password, verify-code and reset-password routes and the prune job; the old lines logged an e-mail address and a token prefix. The coverage file no longer has a `todo` status or a baseline list, and the test fails if any entry is neither audited, read-only nor exempt; both legacy view branches are pinned by a test. `docs/audit-log-runbook.md` covers retention, the daily prune and how to read it, backups and the restore step (run the overdue prune before the feed is reachable), container logs, replay and the switches.
- Findings to act on, not hidden: Docker rotates container logs by size only (`max-size 10m`, `max-file 3` in `deploy/app/docker-compose.yml`), so a fallback line could outlive the 90 days on a quiet server. Since phase 7 those lines carry no address or user agent, so no age cap is needed for that reason; they still hold actor, action and time. Backups are not pruned with the live table. No operator replay script (see phase 4 deviations). `lib/email/service.ts` and the client-side menu-setup component still use emoji `console` lines: they are not routes this work touched.
- Separate, later PR: move future writes from `audit()` and `grants.ts` onto `audit_log` after a release has run cleanly. **Keep both legacy UNION branches** so existing history and writes from a rolled-back app remain visible. Retire old view permissions only after all three readers of the legacy tables have migrated (`listAccountHistory` for the Staff page, `listPlatformAccountHistory` for the platform page, and `listGrantHistory` for `RoleGrantsPanel`, which can keep its last-8 list by reading the feed); that does not authorize removing historical rows or feed branches.
- Removing legacy branches requires its own reviewed migration plan: idempotent backfill keyed by source table and UUID; preserved canonical action, timestamp, business scope, labels and payload; stable legacy `feed_id` values; and verification of counts and field equality by source/tenant. Preserve the existing indefinite legacy retention, including recovery events, instead of silently applying the new table's 24-month/90-day policy. Backfilled rows and UNION branches must never appear twice during transition. Wait until no supported rollback version writes the legacy tables, reconcile any late legacy writes, then verify the feed has no gaps or duplicates before cutting over. The current schema does not yet provide all this provenance/retention machinery; design it in that later plan. Keeping the UNION branches indefinitely is the default until those requirements are met.

Suggested split for review: phases 1+2 one PR, 3 one PR, 4 one PR, 5+6 one PR.

## 13. Out of scope

Tamper evidence against someone with database access (a hash chain anchored to independently trusted checkpoints, or shipping rows to external immutable storage; a database-only chain can be rewritten); alerting ("email the owner when tax rates change"); a per-record "history" button on a menu item; guest-side logs; logging reads; custom retention per restaurant; moving to a log service. Each can be added on top of this table later without changing it.

## 14. Risks

| Risk | Handling |
|---|---|
| A path forgets to log | The coverage ratchet (test 5): a new action or route fails CI until classified; behavioral writer tests (test 6) catch a writer that is listed but not transactional |
| Audit write slows or breaks a hot path | One INSERT on a connection already held; best-effort ones run in `after()`. Pool has 10 connections, so nothing here opens a second connection inside a transaction |
| Sensitive data leaks into stored events or stdout | One sanitized envelope with nested schemas and controlled labels for both destinations; fallback redaction tests |
| Owner sees something they should not | Filtering in the query with `business_id` from the session; test 4 |
| `access.denied` floods the table | Deduplicated per actor and permission per minute, behind a flag, 90-day retention |
| The pgrest shim cannot join a transaction | Routine changes accept possible loss with a sanitized, replayable stdout fallback; money, account, access and platform paths (including QR replacement and the profile update) converted to `withTransaction` in phase 3 |
| Migration number collides | Renumber on rebase; the migration is idempotent |
| Rollback to the previous app version | New table and view are ignored by it; no old column or constraint changes |

## 15. Decisions needed before phase 1

1. **Retention**: 24 months for audit events and 90 days for security events. Right, or do you have a record-keeping requirement that says otherwise?
2. **Owners see their staff's sign-ins and failed attempts** (without IP). Yes or no?
3. **Restaurant admins**: allowed to be given the Activity page at all (`audit:view` delegable), or owner only?
4. **Platform staff names**: shown to restaurants as "Tho Zawa Sho team" (proposed), or by name?
5. **Reads**: log nothing but exports (proposed), or also receipts and revenue analytics?
6. **Routine order flow stays out** (5.4). Agree, or do you want every order created and every dish status move recorded too? That changes volume by roughly ten times.
7. **Super admin and platform admin sign-ins**: kept in the security log with IP (proposed). Fine?
8. **Best-effort routine history**: accept possible loss on process termination or missing container logs (proposed), or require transactional mutation/outbox conversion before those writers ship?
