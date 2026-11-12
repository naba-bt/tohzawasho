# RLS audit: live Supabase policies vs the local Postgres app

Source: the exports in `docs/rls-export/` (`policies.csv`, `rls-enabled.csv`, `functions.csv`,
`storage-buckets.csv`). Row-level security is gone on plain Postgres, so each policy has to be
enforced in code. This records what the policies allowed, where the code enforces it now, and what
was found.

Not in the exports, so still unknown: column-level grants. Foreign-key delete rules (`fk-constraints.csv`)
are mirrored in `db/local/007_on_delete_rules.sql`. The trigger list shows no triggers on any `public` table
(only `storage` and `realtime` internals), so nothing needs mirroring there.

## 1. Problems in the live Supabase project (fix there if it stays live)

These come from the live policies, not from the local code. I have no access to the live project, so
exploitability is not tested.

1. **Any signed-in user may be able to make themselves super-admin.** `user_profiles`
   "Users can update own profile" is `UPDATE` with `id = auth.uid()` and no column limit. With the
   public anon key, `PATCH /rest/v1/user_profiles?id=eq.<me>` with `{"role":"super-admin","status":"approved"}`
   passes the policy unless column grants were revoked (not exported). Fix: revoke `UPDATE` on
   `role`, `status`, `employer_business_id`, `first_login` for `authenticated`, or drop the policy and
   write profiles server-side only.
2. **Business licence documents are public and listable.** Bucket `business-licenses` is `public = true`
   and "Public read access to business licenses" lets anyone read and list `storage.objects` in it.
   Fix: set the bucket private. The super-admin review page links the public URL, so it needs signed
   URLs, or wait for the cutover (the local app already restricts the bucket to super-admins).
3. **Any signed-in user can delete or overwrite any other business's images.** Storage policies for
   `business-images` and `menu-items` check only the bucket, not the owner.
4. **Everyone, including anonymous visitors, can read all `user_profiles` and `business_information`
   rows** ("Public can view ..." with `true`). That exposes phone numbers, roles, staff usernames and
   `employer_business_id`.

## 2. Policy to code mapping

| Table | Live policy | Local enforcement |
|---|---|---|
| `business_information` | owner insert/update/select own; super-admin select; public select all | owner actions resolve the business from the session; public pages select named columns only via the server client; `info-setup` now uses the session user |
| `business_hours` | owner insert/update/select through own business; super-admin select; no delete | written only by `info-setup` and business actions, scoped by session business |
| `menu_categories`, `menu_items`, `menu_item_sizes` | owner full access through own business; public read of active/available rows | `ownsCategory` / `ownsItem` guards and `business_id` filters in `lib/actions/menu`; public menu reads active rows only |
| `menu_setup_status` | owner all; super-admin select | scoped by session business |
| `restaurant_tables` | owner full access; public read of active tables | scoped by `business_id`; delete is now archive; public access only by token |
| `orders`, `payments` | all access for the owner **and** staff of the business (`employer_business_id`) | order and payment actions resolve owner-or-employer from the session and add `business_id` to every update/delete; order items must belong to the business (new) |
| `signup_requests` | super-admin all; user reads own | `/api/admin/signup-requests` checks super-admin; signup writes server-side |
| `user_profiles` | public select; user updates own row (no column limit) | server code only; the profile action updates `phone_number` only; staff changes go through owner-checked employee actions |
| `password_reset_tokens` | service role, or own tokens | server-side `PasswordResetService` only |
| storage | see section 1 | `lib/storage/local.ts` plus the serving route; licence bucket is super-admin only |

## 3. Gaps found and fixed in this pass

- `POST /api/info-setup` had no authentication. It took `userId` from the form, so anyone could mark any
  account's first login complete and create a business for it. It now requires a session, uses the session
  user, and only runs for an owner who still has `first_login = true`.
- `POST /api/auth/complete-first-login` also trusted a `userId` in the body. It now uses the session user.
  Nothing in the app calls it (`completeFirstLoginAction` in `lib/actions/auth/actions.ts` is unused, and
  would fail now because it forwards no cookie).
- Creating an order accepted any `menu_item_id` / `size_id`, including another business's. Item ids are now
  checked against the caller's business first.

Verified against the local database as a second, separate business: ordering its item, deleting or
updating its menu item, and deleting its category are all rejected, and its data is unchanged.

## 4. Delete rules (done)

`db/local/007_on_delete_rules.sql` restores the live rules: deleting a user cascades to the profile, business,
reset tokens and signup request; deleting a business cascades to hours, menu, setup status and tables;
deleting a category or item cascades down to sizes. `orders`, `payments` and `signup_requests.reviewed_by`
have no rule, as live, so a business or table that has orders cannot be hard-deleted (tables are archived
instead). Verified locally: rejecting a signup now deletes the user, profile and request, and deleting a
category removes its items and sizes.

## 5. Still open

- `handle_updated_at()` and `update_updated_at_column()` exist live but no public table uses them, so
  `updated_at` only changes where the code sets it. The local app behaves the same.
- **Login rate limiting** and **password-reset throttling** are not implemented.
- `POST /api/auth/cleanup-expired-tokens` is unauthenticated (it only deletes expired tokens). Protect it
  with the cron secret before it is exposed.
- `get_peak_hours()` exists in the live database but nothing in the code calls it.
- The middleware skips role checks for `/api/*`, so every API route must check its own role. The admin
  routes do; keep that as a rule for new routes.
