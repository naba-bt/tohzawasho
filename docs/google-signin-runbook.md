# Google sign-in: turning it on, moving people over, and recovering an account

For whoever runs the server. Everything here is switched by environment settings (see `deploy/app/env.example`), so each
step can be undone by changing a setting and restarting. The accounts and tables it adds stay.

## 1. One-time setup

1. In Google Cloud Console create an OAuth client (type *Web application*). Authorised redirect URI, exactly:
   `<NEXT_PUBLIC_APP_URL>/api/auth/google/callback`.
2. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OAUTH_FLOW_SECRET` (32+ random characters: `openssl rand -hex 32`).
3. Deploy the release that has migrations 046 to 055 and the Google routes **before** turning anything on, and note it as the
   release a rollback goes back to. Phase 3 support must be live before any Google-only account is created.
4. SMTP must work (invitations are e-mailed): send yourself a password-reset code to check.

## 2. Turning it on, in this order

| Step | Setting | What people can then do |
|---|---|---|
| 1 | `GOOGLE_LOGIN_ENABLED=true`, `GOOGLE_LOGIN_ROLES=super-admin` | The super admin links Google from *Account* (re-enters the password), then signs in with either. |
| 2 | `ADMIN_ROLES_ENABLED=true`, add `platform-admin` | The super admin invites platform admins (*Platform admins*). Each accepts with the Google account of the invited address. |
| 3 | add `restaurant-owner` | Owners link Google from their profile. New restaurants can sign up with Google. |
| 4 | add `restaurant-admin` | Owners invite restaurant admins (*Employees*). |

Waiters, kitchen and bar never use Google, whatever is set.

**Every platform user (super admin and platform admins) must have 2-step verification turned on for the Google account
they use.** The app cannot enforce this without Google Workspace, so ask each person and write down that they confirmed.

## 3. Moving existing people off passwords

1. Ask each owner, restaurant admin and platform user to sign in with their password and **link Google** from their account
   page. Linking needs the password again; an e-mail match alone never links anything.
2. Watch *Sign-in methods* (super admin menu). It lists, per role, who has linked and who has not.
3. Switch passwords off for a role **only when everyone in it shows as linked on the *Sign-in methods* page** (and each has signed in
   with Google at least once). Then set `PASSWORD_LOGIN_ROLES` to the roles
   that keep a password, e.g. `platform-admin`. Leave out the roles you are moving. The super admin, waiter, kitchen and bar always keep
   theirs. A name that is not a role (a typo such as `super_admin`) makes the whole setting ignored and logs a warning, so check the
   app log after changing it.
   Do one role at a time and wait a few days between roles.
   - Password sign-in, password reset and setting a password stop for the roles left out, at every entry point.
   - Anyone in such a role who has **not** linked can no longer sign in. *Sign-in methods* shows a red count for this; if it is
     not zero, put the role back in the list, or recover those accounts (section 4).
4. The **super admin always keeps a password**, whatever the setting says. It is the way back in if Google itself is the problem.
5. Setting `PASSWORD_LOGIN_ROLES` back to empty restores password sign-in only for accounts that still have a password.
   It cannot give a Google-only account one: those need the recovery below.

Sensitive changes (resetting or renaming a staff login) ask a password from roles that still have one. From a role whose
password is off they ask the person to **confirm with Google** (Google asks them to sign in again; it counts for 10 minutes
in that one browser session).

## 4. Recovering an account

For a person who cannot sign in: lost or compromised Google account, changed address, or a locked-out account.

1. **Verify who is asking, outside the app.** The e-mail address on file is not proof. Use something an impostor cannot have:
   a video call and the business licence for an owner, a call to a number you already know for a platform user. Write down what you
   checked.
2. On the server, with `DATABASE_URL` and `NEXT_PUBLIC_APP_URL` set:

   ```
   node scripts/operator-recover.mjs --email owner@example.com --reason "lost phone" --verified-by "video call, saw licence"
   ```

   It ends every session of the account, withdraws any earlier link, writes who verified what and who ran it into the audit log,
   and prints a link that works **once, for one hour**.
3. Give the link only to the person you verified, over a channel you trust. **Whoever opens it and signs in with a Google account gets
   the account.**
4. They open it, choose the Google account they want to use from now on, and are signed in. That account **replaces** the one linked
   before; the old Google account can no longer sign in.
5. Changed your mind or sent it to the wrong place: `node scripts/operator-recover.mjs --email owner@example.com --revoke`.
6. The super admin's own Google access is recovered the same way. The recovery link needs a Google account to open it. The super
   admin always keeps a password (`PASSWORD_LOGIN_ROLES` cannot turn it off), so if Google itself is the problem the way back in is
   that password, or *Forgot password* by e-mail. If Google, the password and the e-mail are all gone, no screen or script here
   can help: that is a database repair by whoever runs the server.

Staff (waiter, kitchen, bar) are not recovered here: the owner resets their username or password on *Employees*.

## 5. Rolling back

- Turn a setting off and restart: `GOOGLE_LOGIN_ENABLED` (Google routes stop), `ADMIN_ROLES_ENABLED` (no new admins or invitations;
  existing admins keep working), `PASSWORD_LOGIN_ROLES` (empty: passwords back for everyone who has one).
- **Do not switch Google off while Google-only accounts exist.** They have no password, so they have no way in until Google is back, and recovery needs Google too.
- The tables and columns stay; the previous release ignores them.

## 6. Deploy checklist for migration 056

`056_profile_scope_check` checks the existing rows first. If any would break the rule it adds nothing, prints a `WARNING` and
**finishes without an error**, so `deploy/app/migrate.sh` records it as applied and does not run it again. Read the deploy log for
that warning after every deploy that carries it. If it is there, repair the rows it names (the query is in the file) and run the
`DO` block by hand; until then the database does not enforce the rule, only the app does.

## 7. Deleting a restaurant

Migration `056_profile_scope_check` makes the database refuse a staff or restaurant-admin account without a restaurant. So **deleting
a restaurant that still has staff or restaurant admins fails** until those accounts are removed (or moved) first. Nothing in the
app deletes a restaurant, so this only matters for an operator doing it by hand in SQL.

## 8. Removing an account that has history

Removing a waiter, kitchen, bar or admin account that has taken a payment, written off a bill or reviewed a signup cannot delete
the row without breaking those records. The account is **disabled** instead: its sessions, password and Google link are removed,
its status becomes `rejected` (every sign-in check refuses that), its sign-in name is freed and it no longer appears in the lists.
The account history says `remove` with `kept: true`.

## 9. What is checked again inside the transaction

Taking or correcting a payment and every session action (answering a guest, closing a table, writing off a bill) re-check the
person's permission **inside the database transaction**, so a grant that is revoked mid-request stops it. Menu, table and
analytics permissions are checked once, at the start of the request: a revoke applies from the next request, and one already past
the check finishes (a few milliseconds of work). Those writes go through the compatibility layer, which cannot join a transaction.

## 10. Who holds what by default

Restaurant admins start with `payment:record` and `session:answer` / `session:write-off`, the same as the owner for those. The Dashboard (`analytics:view`) is the owner's unless the owner allows it for admins (Settings → Roles and permissions), the same way as Activity. Whether
that is the right default is a decision for the owners, not the code: narrowing it means changing the permission table in
`lib/auth/permissions.ts`. Waiters get nothing extra until an owner turns it on (`DELEGATED_PERMISSIONS_ENABLED`), and only `session:answer`
(see and answer guests' requests) can be turned on; cancelling, closing, clearing a table and writing off a bill stay with the owner and admins.
