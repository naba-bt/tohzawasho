# Plan: reliable staff notifications, and "Call a waiter"

Status: **proposal for review, revision 3. This document contains no code.**
Base: `development` at `b8b2513` (after PR #143). Line references are to that commit.
Reviewers: Hemanthlepcha, dnamgyal00, KezangLoday.

### After local testing (2026-11-30, the follow-up to PRs #146–#150)

The owner tested the built feature and changed these points. They override what 5.1 and 5.4 say below.

| Point | Now |
|---|---|
| Staff answer a call | **Done only.** On my way is gone from the staff screens: a busy waiter taps once, after seeing to the table. The guest no longer sees "A waiter is on the way"; after Done the guest's button simply returns. The server still accepts On my way, for a screen on the previous release (expand, then contract). |
| Timings | The wait applies only after the guest's **own Cancel**, and is **20 s** (not 60 s after any end). No wait after Done. **10** new calls per table per 30 minutes (not 6). An unanswered call closes after **20 minutes** (not 10), set when the call is made, so no migration. |
| Counts | The **bell** holds the one count. The sidebar's Orders count is removed. |
| The guest's button (open point 3) | **At the right end of the Food / Drinks row**, in the sticky header, as a small pill that shows the call's state ("Waiter called"). It opens a **popup in the middle of the screen over a dimmed menu**, so the guest's attention is on it: "Call a waiter?" with Call a waiter / Not now, then "A waiter has been called" with OK and Cancel call, and any refusal inside it. A menu without both food and drinks keeps the row under the header (its button opens the same popup). |
| Refusals | Shown where they were asked: inside the popup, or in Your picks. |
| Alert card on a staff page other than Orders | At the **top right, just under the bell** (it was bottom right, easy to miss). A request or call card stays until answered or closed. The OS notification (Windows, phone) is placed by the system. |
| Ordering off | No banner on the menu. Your picks says "This is not an order. Show this list to your waiter." |

### What changed in revision 3

dnamgyal00's review of revision 2 (PR #145, at `146b4a6`) accepted its direction and found two gaps in the call
contract. Both are answered in 5.4, and the tests in section 6 are extended.

| Review point | Answer |
|---|---|
| 1. Rejoining after Cancel was not told apart from replaying an old request. A phone that left and calls again stayed marked as gone, and one request id per caller could not remember both requests. | Membership and requests are now **two separate records**. A caller row says whether the phone is on the call now (`left_at`, `rejoined_at`). A **request log**, written once and never changed, maps each request id to the call and the answer it got. A new request from a phone that left **rejoins** it (after the 60 s cooldown); a replay of any old request returns its original answer and changes nothing, so it can never undo a Cancel or a rejoin. |
| 2. One `tzs_call_<tableId>` cookie name still races: two tabs without a key ask together, the call commits with key A, then the later answer overwrites the cookie with key B. | Call keys use **#140's scheme** (`lib/sessions/http.ts`: `issuedCookies`, `prepareIdentity`): every key has a cookie **name of its own**, and a name never gets another value, so a late answer adds a key and never replaces one. The identity step hands back the oldest key not yet on a call before making a new one. The server recognises the phone by **any** of its keys, so a reload or a Cancel from either tab finds the call. |

### What changed in revision 2

dnamgyal00's review of revision 1 (PR #145) found four gaps in the design and three smaller ones. Each is answered
below. Nothing in the owner's decisions changes.

| Review point | Answer | Where |
|---|---|---|
| 1. Replacing the page sounds would silence orders staff enter themselves: they are neither a request nor a call. | The attention read also lists **new orders** (by submission id, any source) for the owner and waiters. A device skips orders it placed itself, by their request id. Push rules are unchanged; the open screens still ring. | 5.1 |
| 2. One phone key cannot represent a call that a second phone joins. | A call has **callers**, one row per phone. Find-or-create and join are one transaction. Cancel takes only your own phone off the call; the call ends when no caller is left. | 5.4 |
| 3. Creating the call and handing out its cookie in one reply repeats RT01: a lost reply leaves a call no phone can claim. | The phone first gets a **confirmed call identity** (the same pattern as #140's identity step), then calls with an idempotency key, so a retry or a reload finds the same call. The identity has its own cookie and does not change when the guest later joins the table's order. | 5.4 |
| 4. "Send at once" needs a real worker contract: one run claims 20 rows and sends them one by one. | A wake-up flag that is remembered while a run is busy, batches repeated until nothing is due, a drain at start-up and after a reconnect, and a few sends in parallel. "About a second" is the target for the worker to **start**, not a promise of delivery to the phone. | 5.3 |
| Non-blocking: what reset, archive or switching off does to open calls. | They end every open call of that table (or restaurant), and the guest is told. | 5.4 |
| Non-blocking: a push for a request or call already answered. | Checked again just before sending; an answered one is skipped. | 5.3 |
| Non-blocking: the toasts need a table number and a kind, not only ids and counts. | The attention read returns, per item, its kind, table number and age. Never a guest name or a dish. | 5.1 |

## 1. Why

Staff miss orders and requests:

- **Sound often does not play.** The order page beeps only after someone taps it, and a phone left on the shelf never does.
- **Alerts only come on the Orders page.** On Dashboard, Menu, Settings or any other page nothing rings and nothing shows.
- **The sidebar shows no count** on Orders, so a waiting request is invisible from other pages.
- **Push notifications are late or missing.** The owner gets no push at all for a guest's first order, and every push waits for the once-a-minute tick.

Guests also have no way to ask for service without waving or walking up. Restaurants without ordering from phones
need this most: a guest who has built **Your picks** has to catch someone's eye to order.

## 2. Owner's decisions (2026-11-28)

1. "Call a waiter" is switched on and off by the **owner in Settings** (not the super admin).
2. A call goes to the **owner and to waiter logins**. Some restaurants have waiters and some do not, so both are
   notified and either can answer.
3. There is **one reason only: "Call a waiter"**. No menu of reasons, and no "bill" (ask-for-bill was removed on
   2026-11-20).
4. A call **does not carry the guest's picks**. The waiter comes to the table and reads the guest's phone.
5. "Call a waiter" is available **whether or not ordering from phones is on**.

## 3. How notifications work today

| Channel | Where | Triggered by |
|---|---|---|
| Sound, banner, repeating alarm | Only inside `/owner-dashboard/order`: the Tables view (`app/owner-dashboard/order/order-client.tsx`), the Requests tab (`components/requests/TableRequests.tsx`) and the kitchen/bar screen (`components/station/StationScreen.tsx`). Each opens its own live connection (`lib/hooks/useOrderRealtime.ts` → `/api/orders/stream`) and plays Web Audio tones (`lib/utils/notification-sound.ts`). | Changes to `orders` rows, session and request signals, and a poll every 10 to 15 s. |
| Push to a phone | A database trigger writes `notification_outbox` (029), the `tick` container calls `/api/internal/tick` every 60 s (`deploy/app/docker-compose.yml`), `lib/jobs/outbox.ts` sends with `web-push` (`lib/push/service.ts`), and `public/staff/sw.js` shows the notification. | Only `new_lines`: dishes reaching the kitchen or bar. |

## 4. Findings

Found by reading the code at `b8b2513`. Nothing below was reproduced on a phone yet. Section 9 lists the device checks.

### A. Sound

| # | Finding | Where | Effect |
|---|---|---|---|
| A1 | Audio is never created until `primeAudioContext()` runs, and that only happens on a tap inside the order page (order client, `{ once: true }` pointerdown) or on the station screen's container. Nothing on screen says the sound is off. | `notification-sound.ts:30-47`, `order-client.tsx:215-222`, `StationScreen.tsx:326` | A screen nobody has touched since it opened is silent. Arriving from the sidebar does not count: that tap happened before the page loaded. |
| A2 | Only the `suspended` state is resumed. iPhones also use `interrupted` (after a call, a lock or another app's audio), and resuming without a tap fails silently. | `notification-sound.ts:57-60, 98-105` | Sound stops after the phone was locked and never comes back by itself. |
| A3 | The tones are short and quiet: 150 to 220 ms sine or triangle beeps at 35 to 45 % volume. Vibration is ignored on iPhones. | `notification-sound.ts:125-165` | Easy to miss in a kitchen or a busy room. |
| A4 | The Tables view rings only from a live event (`handleOrderInsert` / `handleOrderUpdate`). The 30-second refresh updates the screen without sound. The station screen and the Requests tab compare ids on every refresh and ring for new ones; the Tables view does not. | `order-client.tsx:158-211, 226-270` | A missed live event means a new order appears without a sound. |
| A5 | iPhones silence Web Audio when the ringer switch is on silent. | browser behaviour | Silent on many owners' phones. Safari 17+ has `navigator.audioSession.type = "playback"`, which may fix it (to verify on a device). |

### B. Only the Orders page alerts

| # | Finding | Where | Effect |
|---|---|---|---|
| B1 | The dashboard layout mounts nothing that listens. Every alert lives in a component of the order page. | `app/owner-dashboard/layout.tsx` | No sound, toast or alarm on any other page. The repeating alarm stops as soon as you leave. |
| B2 | Every `useOrderRealtime` call opens its own `EventSource`. The order page opens two (Tables and Requests) and the dashboard one more. Each stream also checks the login every 15 s. | `useOrderRealtime.ts:63-95`, `app/api/orders/stream/route.ts:70-83` | More connections and database reads than needed. There is no one place that knows what is waiting. |
| B3 | Waiters hear no station or request signals: the stream gives them nothing but order changes. | `stream/route.ts:61` | Nothing to build "Call a waiter" for waiters on today. |

### C. No count in the sidebar

| # | Finding | Where | Effect |
|---|---|---|---|
| C1 | The sidebar item shows only its icon and title. No badge exists anywhere. | `components/owner-nav/nav-main.tsx:53-71` | A waiting request is invisible from other pages. |
| C2 | On a phone the sidebar is a closed sheet, so a sidebar badge alone is not seen. | `components/ui/sidebar` | The count must also show on the header's menu button. |

### D. Push

| # | Finding | Where | Effect |
|---|---|---|---|
| D1 | **Only `new_lines` is ever pushed** (`messageFor` returns null for every other kind). A guest's first order is a held submission plus a `table_access_requests` row, and no outbox row is written for it. Large orders and resumes are the same. | `lib/push/message.ts:19-26`, `lib/sessions/first-order.ts:139-155` | The owner's phone stays silent for the one thing only the owner can answer. The order waits until someone looks at the screen. **The biggest gap.** |
| D2 | The outbox is only sent by the tick, every 60 s, and a failed send backs off 30 s, 60 s, 2 min and so on. | `deploy/app/docker-compose.yml:54-66`, `lib/jobs/outbox.ts:62-75` | A push arrives 0 to 60 s late, often more. |
| D3 | A tap on a notification focuses any open `/owner-dashboard` window but never navigates it. | `public/staff/sw.js:39-54` | It lands on Menu or Settings instead of Orders. |
| D4 | The notification has no `vibrate`, `renotify` or `requireInteraction`. | `sw.js:30-35` | On a computer it disappears after a few seconds. On Android it may be quiet. |
| D5 | Owner devices (station null) get every `new_lines`, including orders the owner or a waiter just typed in themselves. | `lib/push/service.ts:80-84` | Noise, which is why people turn notifications off. |
| D6 | The notification switch (`PushToggle`) is only on the Orders page and the station screen, and waiters cannot subscribe (`PUSH_ROLES`). | `lib/actions/push/actions.ts:12` | The owner has to find it there, and waiters cannot get pushes at all. |
| D7 | With the screen off, a phone's browser is frozen. No page sound or alarm can play, so push is the only thing that can reach it. The app never says so. | browser behaviour | Staff expect the page to ring with the screen off. |

### E. Live connection and smaller items

| # | Finding | Where | Effect |
|---|---|---|---|
| E1 | The three `LISTEN` connections have no keep-alive and no health check. A connection that dies without an error keeps "listening" and hears nothing until the server restarts. After a reconnect, screens are not told to catch up. | `lib/realtime/orderChanges.ts`, `sessionChanges.ts`, `stationEvents.ts` | Live updates can stop silently. The polls hide it, but sounds are lost (A4). |
| E2 | The Requests board stops polling when ordering is off and nothing is live (`idle`). | `TableRequests.tsx:95, 111-113` | With "Call a waiter" this would leave calls unheard in exactly the restaurants that need them. Calls must not rely on it. |
| E3 | `bill` and `batch_ready` outbox rows are still written and never pushed (features removed on 2026-11-20 and 2026-11-21). | 026, 030 | Dead rows. A later contract step can drop them. Not part of this plan. |

## 5. Design

### 5.1 One alert centre for the staff app

A `StaffAlertsProvider` mounted once in `app/owner-dashboard/layout.tsx`, for every staff role:

- **One live connection per tab.** `useOrderRealtime` becomes a subscription to the provider's shared `EventSource`
  instead of opening its own (B2).
- **One read of what is waiting:** `GET /api/staff/attention` (no-store, `requireRole` for owner, waiter, kitchen
  and bar), re-read on every live signal and every 15 s. It returns a list of items, each with a stable id, its kind,
  the table number, its age and, for a new order, the request id it was placed with. Never a guest name or a dish.
  Scoped by role, and always to the signed-in user's restaurant:

  | Role | Items |
  |---|---|
  | Owner | requests (first order, large order, resume, joins left unanswered), open waiter calls, **new orders** |
  | Waiter | open waiter calls, **new orders** |
  | Kitchen, bar | their station's new lines (as the station screen today) |

- **New orders** replace the Tables view's own "New order at Table N" sound (`order-client.tsx:226-270`), so an
  order a waiter types in still rings on the owner's laptop, and the other way round. An item is one submission
  (`order_submissions.id`) of any source, staff or guest, from the last 10 minutes, whose lines were put on the
  stations (pending or later; a held first order is a request until accepted). A guest round that needs no answer
  is a new order too.
- **No ring for your own order.** A staff order already carries a per-device request id (`AddOrderPanel.tsx:283`,
  `order_submissions.client_request_id`). The provider remembers the request ids this device sent in the last 10
  minutes and never rings for them. The same person's other device still rings, because the order did not come
  from it.
- **It rings by id, not by event.** A new id rings once; the existing `useAlarm` repeats it every 60 s until it is
  tapped or answered (requests and calls at most 3 times, as today; a new order rings once and is not repeated, as
  the Tables view does today). A missed live event is caught by the next read and still rings (fixes A4). The first
  read after the page opens only records what is there and rings for nothing, as the screens do today.
- **On a page other than Orders**, a toast such as "Table 5 is calling a waiter", "Table 3: first order" or "New
  order at Table 2", with **Open**, which goes to Orders.
- **Badges:** a count on the sidebar's **Orders** item and on the header's menu button (C1, C2). Requests and calls
  count until answered; new orders count until tapped or seen on the Tables view; new dishes count for kitchen and
  bar only.

The Tables view, the Requests tab and the station screen keep their own data and actions. They stop playing sounds
and opening connections themselves. The Tables view keeps its per-table unread counts and history, fed by the same
shared connection. Its other in-page messages (dishes added, cancelled, ready, paid) are not part of this change and
keep working as they do.

### 5.2 Sound you can trust

- **"Sound is off. Tap to turn on"**: a bar under the header whenever the audio is not `running`. It is checked when
  the screen opens, on `visibilitychange` and before each ring. One tap anywhere on the staff app primes and resumes
  the audio (A1, A2).
- **A proper chime:** louder and longer (about 1 s), played up to three times per ring, with different sounds for an
  order, a request and a waiter call (A3).
- **A "Test sound" button** next to the bar and in Settings.
- On iPhones, set `navigator.audioSession.type = "playback"` where it exists, so the ringer switch does not mute it
  (A5, to verify on a device).
- The wake lock stays as it is.

### 5.3 Push that arrives

- **New outbox kinds, written by triggers** (one migration, expand only):
  - `request`: when a `table_access_requests` row of kind `first_order`, `large_order` or `resume` is inserted.
    Owner devices only. Text: "Table 3 has sent its first order" / "a large order" / "wants to continue its tab".
    Joins are answered by the captain, so they are not pushed.
  - `waiter_call`: when a call is made (5.4). Owner and waiter devices. Text: "Table 5 is calling a waiter".
  - `new_lines` keeps going to its station. Owner devices get it only when the submission came from a guest, not
    when staff typed it (D5).
  - A table number on a locked screen is acceptable. Dish names and guest names still never appear.
- **Sent without waiting for the tick** (D2). The contract:
  - **Wake-up.** A statement-level trigger on `notification_outbox` does `pg_notify('outbox_new')`. Each app server
    keeps one `LISTEN` connection, started at boot from `instrumentation.ts` (`register()`, Node runtime only, see
    `node_modules/next/dist/docs/01-app/02-guides/instrumentation.md`). The signal carries nothing; it only means
    "look".
  - **One worker per server, and nothing is forgotten.** A signal that arrives while a run is busy sets a `wakeAgain`
    flag instead of starting a second run. When the run ends, it starts again if the flag is set.
  - **A run drains.** It claims a batch (20 rows, as now) and repeats until a claim comes back with fewer than 20, so
    21 rows written in one commit (one signal) all go in the same run.
  - **Sends in parallel within a batch**, a few at a time (proposed 5), each still capped at 10 s, so one slow push
    service does not hold up the rows behind it. The order of rows only matters for the screens, which deduplicate
    by id.
  - **Start-up and reconnect.** The worker runs once when the server starts and again whenever its `LISTEN`
    connection reconnects, because a signal sent while it was not listening is lost.
  - **Backstop.** The minute tick keeps calling `deliverOutbox()`; the lease already stops two runs (in one server,
    two servers or the tick) from taking the same row.
  - **The target** is that the worker **starts** within about a second of the commit. It is not a promise that the
    phone shows it then: the push service and the phone add their own delay, and a failed send still backs off.
- **No push for something already answered.** Just before sending a `request` or `waiter_call` row, the worker
  checks that the request is still pending or the call still open (as it already does for `batch_ready` in
  `nothingToAnnounce`). If not, the row is marked sent without pushing.
- **Who gets what:** `push_subscriptions` gets a nullable `role` column. Existing rows read as before: station null
  means owner. Waiters may subscribe (`PUSH_ROLES` adds `waiter`).
- **The notification itself** (`sw.js`): `vibrate`, `renotify: true`, and `requireInteraction: true` for requests
  and calls. A tap opens or **navigates** an open staff window to the message's page (D3).
- **The switch** moves to the header (a bell) and to Settings, for owner, waiter, kitchen and bar. It says plainly
  that a phone needs it to hear anything while its screen is off (D6, D7).
- **The live connection:** TCP keep-alive on the three `LISTEN` clients, a `SELECT 1` every 30 s that reconnects on
  failure, and after a reconnect a `resync` signal so screens read again (E1).

### 5.4 Call a waiter

**Setting.** `business_settings.waiter_call_enabled boolean NOT NULL DEFAULT false`, switched by the owner on a new
Settings card. It is independent of ordering from phones. The guest's menu page is cached for 15 minutes, so the
switch travels on the live poll the menu already makes (`/api/t/[token]/availability`), as ordering on/off does.
Turning it on or off shows or hides the button within about 20 seconds.

**Guest (`/t/[token]`):**

- A **Call a waiter** button: in the menu's header area, and inside the list sheet (Your picks, Our order, Your
  order). Kezang to design where exactly.
- Tap → "Call a waiter to Table 5?" → **Call**. Then: "A waiter has been called" with **Cancel**. Then: "A waiter is
  on the way" once staff tap **On my way**. Calling again is offered after the call ends.
- When a second phone at the same table calls while a call is open, it is told "A waiter has already been called
  for this table" and is shown the same state, with its own **Cancel**.
- If nobody answers in 10 minutes: "Nobody has answered yet. Call again, or wave to the staff."
- When staff end the call, or the owner resets or archives the table or switches calls off: "This call has ended."
- The phone reads its call's state every 10 s while it is on a call, and not otherwise. A reload reads it once.

**Server, the call:**

- `waiter_calls`: `id`, `business_id`, `table_id`, `status` (`open`, `acknowledged`, `done`, `cancelled`,
  `expired`), `created_at`, `acknowledged_at` and `acknowledged_by` (a staff user id), `closed_at`, `closed_by` (a
  staff user id, or null when the guests, the tick or a reset closed it) and `close_reason`, `expires_at`.
- **One open call per table:** a partial unique index on `table_id` where `status IN ('open','acknowledged')`.
- `waiter_call_callers`: **whether a phone is on a call now.** One row per phone key and call: `call_id`, `key_hash`,
  `joined_at`, `left_at` (null while on the call), `rejoined_at`. Unique on (`call_id`, `key_hash`). This row
  changes when the phone joins, leaves or rejoins.
- `waiter_call_requests`: **what each request got, written once and never changed.** `table_id`, `key_hash` (the
  key the request acted with), `client_request_id`, `action` (`call` or `cancel`), `call_id` (null when refused),
  `outcome` (`created`, `joined`, `rejoined`, `already_on`, `left`, `call_cancelled`, or a refusal reason such as
  `cooldown`, `limit`, `switched_off`), `created_at`. Unique on (`key_hash`, `client_request_id`). It is written in
  the same transaction as the change it describes, and pruned with the call history (after 7 days).

**Server, the phone's identity** (answers RT01 and the two-tab race, as #140 did for start and join):

- A phone that calls gets a **call key** first: `POST /api/t/[token]/call-identity` sets an httpOnly cookie and
  **creates nothing**. The phone sends its call only after this answer has arrived. If the answer is lost, the phone
  asks again, which is harmless.
- **The same scheme as #140** (`lib/sessions/http.ts`: `issuedCookies`, `prepareIdentity`), with its own prefix:
  - every key has a cookie **name of its own**: `tzs_call_<tableId>_<random>` (with `__Host-` where cookies are
    secure). A name never gets another value, so a late answer can **add** a key but never replace one;
  - the identity step gives back the **oldest key not yet on any call** under its existing name, and only makes a
    new key (under a new name) when there is none, so tabs asking together are usually handed the same key;
  - the server reads up to the **10 newest** call keys the phone holds for that table, as #140 does.
- **The phone is recognised by any of its keys.** `GET` returns the call any of its keys is on. `Cancel` acts on that
  call. Calling again finds a caller row of any of its keys. So two tabs that were handed different keys, in either
  order, with a call committed between the two answers, still see and cancel the same call after a reload.
- The call keys are **their own cookies**, separate from the table session's `tzs_table_<tableId>`. A guest who
  calls first and joins the table's order later keeps the same keys, so the call still belongs to that phone. Only
  hashes are stored. They hold no name, and they live as long as the table cookie does.
- `POST /api/t/[token]/call` and `DELETE /api/t/[token]/call` each carry a `client_request_id`, made once per tap.
  All the routes are no-store and keep to the guest routes' rules (JSON body, thin route, the service in
  `lib/sessions/waiter-call.ts`).

**Server, calling, joining, cancelling and rejoining** (one short transaction each):

- **A replay comes first.** If any of the phone's keys already has a `waiter_call_requests` row with this
  `client_request_id`, the answer is that row's recorded outcome plus the call's state now. **Nothing else happens**:
  an old Call replayed after a Cancel does not put the phone back, and an old Cancel replayed after a rejoin does not
  take it off. A lost reply, a retry or a reload therefore never makes a second call, and never undoes anything.
- **Call** (a new request):
  - lock the table's open call if there is one; otherwise insert one (on a conflict with the unique index, read the
    winner). Two phones pressing at the same moment end up on one call;
  - if one of the phone's keys has a caller row on this call that is **on the call**, the outcome is `already_on`;
  - if it has a row that **left**, the phone **rejoins**: `left_at` is cleared and `rejoined_at` set, after the
    cooldown;
  - otherwise a caller row is added with the key the phone acted with: a key already on this call if it has one,
    otherwise its oldest key not on any call;
  - only creating a call writes the outbox row. Joining or rejoining does not ring again.
- **Cancel** (a new request): takes **only this phone** off the call (`left_at`). The call itself is cancelled, and
  staff are told, only when no caller is left. A phone still waiting keeps the call open.
- **Staff Done** closes the call for every caller.
- **Rules, checked in the same transaction as the call:**
  - the switch is on, and the table exists and is not archived;
  - a phone (any of its keys) may call or rejoin **60 s** after it last left or its call ended;
  - at most **6 new calls per table per 30 minutes** (joining or rejoining an open call does not count).
  These matter because a photo of a QR code works from anywhere. A refusal is recorded too, so a retry of the same
  request gets the same refusal. A new tap is a new request.
- **What ends a call besides staff:**
  - the tick expires calls still `open` after 10 minutes, and closes `acknowledged` ones after 15;
  - the owner's **Reset** or **Archive** of the table ends its open call (`close_reason`), in the same transaction;
  - switching the setting off ends every open call of the restaurant.
- **Triggers:** inserting a call writes the `waiter_call` outbox row (push and live signal). Every change to a call
  or its callers sends the session signal with the table id, so staff screens and the guests' phones update at once.

**Staff (owner and waiter):**

- A **Calls** strip at the top of the Orders page, above the Tables and Requests tabs, so a waiter (who has no
  Requests tab) sees it too: "Table 5 · calling a waiter · 2 min", with **On my way** and **Done**.
- The first answer wins (a conditional update). The other staff see "Karma is on the way". Staff names are shown to
  staff only; the guest sees only "A waiter is on the way".
- Calls count in the badges and ring from any page (5.1), and are pushed (5.3). A call rings again every 60 s until
  someone answers it, at most 3 times, like a request.
- Actions are `requireRole(OWNER_OR_WAITER)`, and the business is always the signed-in user's.

## 6. Delivery: four pull requests

Each one ships on its own and leaves the app working. Migrations are expand only (the previous app version keeps
working after them); the next free numbers are 037 and 038.

**PR 1: server-side push and the live connection.** Fixes D1 to D5 and E1.

- Migration `037_push_requests.sql`: `push_subscriptions.role`, the `request` outbox trigger, the guest-only rule for
  owners' `new_lines`, and the statement trigger that sends `outbox_new`.
- The `instrumentation.ts` listener and the delivery worker (5.3: wake-up flag, draining runs, parallel sends,
  start-up and reconnect drains).
- `messageFor` for the new kinds, and the "already answered" check before sending.
- `sw.js`: notification options and tap navigation.
- `LISTEN` health checks and the `resync` signal.
- Tests:
  - database tests for each trigger: one row per request, none for joins, no owner row for staff-placed lines;
  - `messageFor` texts carry no dish or guest name;
  - the worker, with a fake push client: 21 rows written in one commit are all sent in one run; a row inserted
    while a run is busy is sent by the follow-up run, not left for the tick; rows written while the listener was
    down are sent at reconnect; one slow send does not hold up the others; a request answered before its turn is
    not pushed.

**PR 2: the alert centre, badges and sound.** Fixes A1 to A4, B1, B2, C1, C2, D6 and D7.

- `StaffAlertsProvider` and the shared live connection.
- `/api/staff/attention`.
- The sidebar and header badges, and toasts on other pages.
- The "Sound is off" bar, the new chimes and the test sound.
- The push switch in the header and Settings, with waiters allowed.
- Tests:
  - units for "rings by new id" (first read rings nothing, a missed event rings on the next read), the badge counts
    per role, and the audio state machine;
  - **staff orders between devices**: a waiter device places an order while the owner's device is on Dashboard and
    another is on Orders. Both owner devices ring and show it; the waiter's own device does not. The same with the
    owner placing and the waiter listening;
  - `/api/staff/attention` per role: a waiter never gets requests, kitchen and bar only their station, no guest name
    or dish in any answer, another restaurant's items never.

**PR 3: Call a waiter.**

- Migration `038_waiter_calls.sql`: the setting, `waiter_calls`, `waiter_call_callers` and
  `waiter_call_requests`, their indexes and triggers, and the outbox kind.
- The service, the three routes (`call-identity`, `call`), and the tick expiry.
- Ending calls on Reset, Archive and switching the setting off.
- The guest button and its states.
- The Calls strip, the Settings card, and push for owner and waiter.
- Tests:
  - database: one open call per table; two phones calling at once give one call with two callers; the cooldown; the
    per-table limit (joins do not count); the switch; archived tables; expiry; first staff answer wins; waiter and
    owner may answer, kitchen and bar may not; Reset, Archive and switching off end the call;
  - **two phones**: both poll after joining; one cancels and the call stays open for the other; the second cancels
    and the call is cancelled; staff Done ends it for both;
  - **lost replies (RT01)**: the call's reply is lost and the same request is sent again, giving the same call; the
    phone reloads and finds its call; the identity reply is lost and asked again, creating nothing;
  - **call before joining**: a phone calls, then starts or joins the table's order, and still sees and can cancel
    its call;
  - **rejoin versus replay**: A and B join one call → A cancels (B keeps it open) → A calls again within 60 s and is
    refused (`cooldown`), still gone → after 60 s A calls again with a new request id and is back on the call
    (`rejoined`). Then, while the call is still open, replaying A's **first** Call returns `joined` and A's Cancel
    returns `left`, and A **stays on** the call. Staff press Done; replaying all three of A's request ids returns
    their original outcomes and changes nothing;
  - **two tabs, two keys**: two tabs without a key ask for one at the same time and are given different keys; a
    call is committed with one key between the two answers. Test both orders in which the answers arrive. After a
    reload, `GET` from either tab finds the call, and Cancel from either tab takes the phone off. When an unused key
    exists, the identity step hands it back instead of making an eleventh;
  - the request log: unique per key and request id, never updated after insert, pruned with the history;
  - routes: no-store, JSON body only, no name in any answer.

**PR 4: checklist and devices.** Add "Call a waiter" and the notification steps to `docs/test-restaurant.md`, then
run section 9 on real phones.

## 7. What does not change

- The kitchen and bar screens' layout and actions, and the Requests cards and their answers.
- Push stays best effort. The screen's sound and alarm stay the main channel while a screen is open.
- No guest name ever reaches a staff screen or a notification.

## 8. Open points for review

1. **Default of the switch.** Proposed: off. The owner turns it on, as with ordering from phones.
2. **Owner pushes for later customer rounds.** Proposed: yes, since they come from guests. If owners find it noisy,
   it can become a setting later.
3. **Where the guest's button sits.** Kezang to design.
4. **A reminder push** for a call nobody has answered after 2 minutes. Proposed: not now; the in-app alarm repeats.

## 9. Checks on real devices (PR 4)

On an Android phone (Chrome) and an iPhone with the app on the Home Screen, for the owner, a waiter and the kitchen:

- Open the Orders page and touch nothing: the "Sound is off" bar shows; one tap turns sound on.
- Stay on Dashboard or Menu: a first order and a waiter call ring and show a toast, and the Orders badge counts them.
- A waiter places an order on their phone: the owner's laptop rings, the waiter's phone does not.
- Lock the phone: the push arrives within a few seconds; tapping it opens Orders.
- The iPhone with its ringer switch on silent: does the in-app chime play?
- The guest calls a waiter with ordering on, and again with ordering off from Your picks. The second tap within 60 s is
  refused politely. On my way updates the guest's phone. Owner and waiter both see who is going.
- Two guest phones at one table call; one cancels; staff still see the call; the other phone still shows it. A minute
  later the first phone calls again and is back on the same call.
- Open the menu in two tabs on one phone, tap Call in one, reload both: both show the call, and Cancel works in either.
- Put the guest's phone in airplane mode just after tapping Call, then back on: it shows the same call, not a second.
