# Plan: 404, error and "no access" pages, and the routing details around them

Status: **phases 1 to 5 built on `feat/error-and-not-found-pages` (2026-12-05), not yet committed or reviewed.** Decision taken: a signed-out visitor sees the 404. Left out on purpose: the JSON 404 for unknown `/api/*` URLs (5.3), and the dead `/restaurant-dashboard` and `/api/restaurant` entries (they now live in `lib/auth/route-areas.ts`). No database change; every phase ships alone.
Checked against: `feat/admin-dashboard-grant` at `eeefb5e`, and the Next.js docs in `node_modules/next/dist/docs` (not-found, error, global-error, forbidden).

## 1. Goal

Whoever lands on a page that does not exist, a page that crashed, or a page they may not open, sees a page that belongs to this app, says what happened in plain words, and offers one way forward. Today most of these cases fall through to Next's built-in pages.

## 2. What exists today (checked in the code)

| Case | Today |
|---|---|
| Unknown URL, signed in | Next's built-in "404 | This page could not be found". There is **no** `app/not-found.tsx`. |
| Unknown URL, signed out | **Never a 404.** `proxy.ts` only lets the `publicRoutes` list through; every other path redirects to `/login`. A mistyped `/abuot` shows the login page. |
| `notFound()` on a guest menu (`/t/[token]`, `/menu/[businessId]`, `/menu/[businessId]/[tableId]`) | The same built-in page. A guest who scans a retired or replaced QR code gets "404" with no word about what to do. |
| `notFound()` on `/receipt/[paymentId]` | Built-in page, with no way back to the order page. |
| `notFound()` on Activity (owner and super admin, when the audit screen is off) | Built-in page that **replaces the dashboard**: no sidebar. |
| Crash on a staff screen | Handled: `app/owner-dashboard/error.tsx` (stale-build aware, issue #98). |
| Crash on a guest menu | Handled: `components/customer-menu/MenuError.tsx` (issue #173). |
| Crash on Activity | Handled: two small `error.tsx` files. |
| Crash anywhere else (super admin pages, login and signup, landing, receipt, menu preview) | Next's built-in "This page couldn't load". There is **no** `app/error.tsx` and no segment `error.tsx` for `super-admin-dashboard`. |
| Crash in the root layout (for example `AuthProvider`) | Next's built-in white page. There is **no** `app/global-error.tsx`. |
| A person without the right role or grant | Silent redirect: `proxy.ts`, `ProtectedRoute` and `requirePagePermission` send them home with no word. |
| Loading state on super admin pages | Only Activity has `loading.tsx`. The layout is `force-dynamic`, so a click on Restaurants or Platform admins shows nothing until the server answers. |

Related routing details found on the way:

1. **`/business-owners` is missing from `publicRoutes` in `proxy.ts`.** A signed-out visitor is redirected to `/login`, although `sitemap.ts` and `robots.ts` advertise the page. This is a bug on its own, whatever else is done here.
2. **`public/googlef5a9e7be3fb18854.html`** (Google Search Console verification) is not in the proxy's static-file list (`.html` is missing) and the matcher does not exclude `.html` either. A signed-out request should be redirected to `/login`, which would fail the verification. Not exercised yet: check by request before changing.
3. The root layout sets `alternates.canonical: "/"`. Pages that do not set their own inherit it, so a guest menu page would claim to be a copy of the home page. Menus are not in the sitemap and not disallowed in `robots.ts`. Read from the code, **not yet checked in a build.**
4. `proxy.ts` still lists `/restaurant-dashboard` and `/api/restaurant`. No such routes exist; they are dead entries (harmless).

## 3. Phases

### Phase 1: the 404 pages (the core of the request)

1. **`app/not-found.tsx`** (server component, no data, so it stays static). The app's look: logo, "This page doesn't exist", one line, a button. Renders inside the root layout, so fonts and `AuthProvider` are there. Handles every unmatched URL and every `notFound()` that has no closer file. The button goes to `/` for a signed-out visitor, and to `homeFor(role)` for a signed-in one, through a tiny client component that reads `useAuthProfile` (the page itself stays static).
2. **Guest 404, `app/t/not-found.tsx` and `app/menu/not-found.tsx`**, both exporting one shared `components/customer-menu/MenuNotFound.tsx`, styled like `MenuError` (`font-menu`, centred, no navigation). Words for a guest, who may be at a table: "This QR code isn't active. Ask a member of staff for help." No link to the website, no jargon. Covers the three `notFound()` calls on guest pages.
3. **Dashboard 404, `app/owner-dashboard/not-found.tsx` and `app/super-admin-dashboard/not-found.tsx`**: render inside the dashboard layout, so the sidebar stays. This fixes the Activity case. (An unmatched URL such as `/owner-dashboard/xyz` has no matching segment, so it gets the root page, which already offers the way back.)
4. **Receipt**: a `app/receipt/not-found.tsx` that says "This bill could not be found" and links back to `/owner-dashboard/order`. A bill an owner may not read and a bill that does not exist must keep looking the same (`getReceiptData` already returns one answer for both); do not add words that tell them apart.

All of these return a real 404 status and Next adds `noindex` by itself (not-found docs).

### Phase 2: the proxy

1. Add `/business-owners` to `publicRoutes`. Add a test next to the existing proxy tests.
2. **Let unknown paths reach the 404 page when signed out.** Today the proxy is an allow-list: anything not public goes to `/login`. Change the signed-out branch to redirect only for the known protected prefixes (`/owner-dashboard`, `/super-admin-dashboard`, `/receipt`, `/menu-preview`, `/information-setup`) and let anything else fall through. `/api/*` already falls through.
   - Note, so nobody files it as a bug: an unknown address *under* a guarded area (`/owner-dashboard/nope`) goes to `/login` when signed out (it is below a guarded prefix, and the existence of such pages is not shown to a signed-out visitor) and is a 404 when signed in. Anything outside the guarded areas is a 404 for both.
   - Risk: a **new protected page added later and not listed** would become reachable signed out. Guard against it with a test that walks `app/**/page.tsx` and fails when a route is neither in `publicRoutes` nor under a protected prefix. The pages also check the session themselves (`page-guard`, `ProtectedRoute`, the actions), so this is a second line, not the only one.
   - **Needs a decision** (section 4, question 1).
3. After a check by request, add `.html` to the proxy's static-file exclusions, or add that one path to `publicRoutes`, so the Google verification file is served signed out. The narrower fix (the one path) is the better one: `.html` files are not otherwise expected in `public/`.
4. Leave the dead `/restaurant-dashboard` and `/api/restaurant` entries alone, or remove them in a separate clean-up; not part of this plan.

### Phase 3: crash pages for what has none

1. **`components/ErrorScreen.tsx`**: one shared client component for the generic "Something went wrong": title, one line, "Try again" (calls `reset`), a link home. If the error is a stale-build error (`isStaleActionError`), show the existing "An update is ready" text with a Reload button instead, so a signed-out person with an old tab is told the same thing a waiter is. Shows `error.digest` as "Reference: …" when there is one, so a person can quote it and we can find the server log line (it also lines up with the request id of `docs/plans/audit-logging.md`, section 7). Never shows the message of the error.
2. **`app/error.tsx`** uses it (covers landing, auth, receipt, menu preview).
3. **`app/super-admin-dashboard/error.tsx`** uses it, so a crash keeps the sidebar.
4. **`app/global-error.tsx`**: its own `<html>` and `<body>`, no layout above it, so no `AuthProvider`, no Toaster, no fonts from the layout. Plain, light page with a Reload button, styled with the brand's colours inline (importing `globals.css` is allowed and is simplest; check that it does not pull in the font variables it cannot get). Uses `<title>` instead of `metadata`, which a client file cannot export.
5. The three existing error files stay as they are (the owner screen has its own wording about orders and payments).

### Phase 4: loading state for super admin pages

`app/super-admin-dashboard/loading.tsx`, the same skeleton pattern as `app/owner-dashboard/loading.tsx`. Also check `owner-dashboard/guide` and `owner-dashboard/setup`, which have no file of their own and fall back to the dashboard-level one (probably fine; confirm).

### Phase 5: optional

1. **Say why a person was sent away.** Redirect with `?notice=no_access` and show one toast ("You don't have access to that page") on arrival, for the three silent redirects. Small, and it ends the "I clicked and nothing happened" report. Not Next's `forbidden()`/`unauthorized()`: they need the experimental `authInterrupts` flag and this app's redirects already work.
2. **Canonical and indexing of guest pages** (detail 3 above): after checking the rendered HTML, give `/t`, `/menu` and `/receipt` their own `alternates` or `robots: { index: false }`, and add `/receipt`, `/menu-preview` to `robots.ts` disallow.
3. A JSON 404 for unknown `/api/*` URLs (today Next's HTML page). Only matters if a client expects JSON; skip unless one shows up.

## 4. Decisions needed

1. **Signed-out unknown URL**: show the 404 (recommended: it is what every site does, and it makes a broken link visible) or keep sending to `/login` (nothing to build, but a typo in a link or a QR path looks like a login problem). If 404, accept the "list the protected prefixes + guard test" change in phase 2.
2. **Wording and look** of the root 404 and the guest 404: proposed text above is a placeholder; the brand wants a say (illustration? `public/tired.png` already exists and may fit).
3. Whether to show **"Reference: digest"** to a guest on the menu error page too (not proposed: guests are told nothing technical today).

## 5. Tests and checks

- Vitest: the proxy cases (`/business-owners` signed out passes; unknown path signed out passes; each protected prefix signed out still redirects; the guard test over `app/`). The existing `staff-roles-proxy.test.ts` and `admin-roles-routing.test.ts` show the setup.
- `isMenuNotFound` already has tests (`menu-page-errors.test.ts`): extend them so a retired token still ends in `notFound()` and a database failure still throws (the #170 / #173 rules must not regress).
- By hand, in `next dev` and once in a production build (`next build && next start`, because status codes and static caching differ): `/nope` signed out and signed in, `/t/bogus`, `/menu/bogus`, `/receipt/bogus`, `/owner-dashboard/nope`, Activity with the flag off, and a thrown error in each segment (a temporary `throw` in one page per segment, removed afterwards). Check the status code each time (`curl -I`), not only the picture.
- Check each page in a phone-width window; the guest ones are opened from a QR code.

## 6. Order and size

Phase 1 and the `/business-owners` line of phase 2 first (one small PR). Then phase 3, then the rest of phase 2 after the decision, then 4 and 5. Branch from `development`, not from `feat/admin-dashboard-grant` (unrelated work). `development` deploys to production, so each PR is checked on a production build before merge.
