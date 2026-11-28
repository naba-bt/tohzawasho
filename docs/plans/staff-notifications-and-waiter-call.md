# Plan: reliable staff notifications, and "Call a waiter"

Status: **proposal for review, revision 1. This document contains no code.**
Base: `development` at `b8b2513` (after PR #143). Line references are to that commit.
Reviewers: Hemanthlepcha, dnamgyal00, KezangLoday.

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
  and bar), re-read on every live signal and every 15 s. It returns ids and counts only:
  - owner: requests (first order, large order, resume, joins left unanswered) and open waiter calls;
  - waiter: open waiter calls;
  - kitchen and bar: their station's new lines.
- **It rings by id, not by event.** A new id rings once; the existing `useAlarm` repeats it every 60 s until it is
  tapped or answered. A missed live event is caught by the next read and still rings (fixes A4).
- **On a page other than Orders**, a toast such as "Table 5 is calling a waiter" or "Table 3: first order", with
  **Open**, which goes to Orders.
- **Badges:** a count on the sidebar's **Orders** item and on the header's menu button (C1, C2). Requests and calls
  count; new dishes count for kitchen and bar only.

The Tables view, the Requests tab and the station screen keep their own data and actions. They stop playing sounds
and opening connections themselves.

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
- **Sent immediately** (D2): a statement trigger on `notification_outbox` does `pg_notify('outbox_new')`. Each app
  server keeps one `LISTEN` connection, started at boot from `instrumentation.ts` (`register()`, Node runtime only,
  see `node_modules/next/dist/docs/01-app/02-guides/instrumentation.md`), and runs `deliverOutbox()` within about a
  second, one run at a time. The lease already stops two runs from taking the same row. The minute tick stays as the
  backstop.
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
- If nobody answers in 10 minutes: "Nobody has answered yet. Call again, or wave to the staff."
- The phone reads its call's state every 10 s while a call is open, and not otherwise.

**Server:**

- `waiter_calls` table: `id`, `business_id`, `table_id`, `session_id` (null when there is no table session), the
  hash of the phone's key, `status` (`open`, `acknowledged`, `done`, `cancelled`, `expired`), `created_at`,
  `acknowledged_at` and `acknowledged_by` (a staff user id), `closed_at` and `closed_by`, `expires_at`.
- **The phone's key:** the table's existing cookie (`tzs_table_<tableId>`) when the phone has one, otherwise a new
  httpOnly per-table cookie made for calls. Only its hash is stored, and there is no name.
- `POST /api/t/[token]/call` makes a call, `DELETE` cancels this phone's open call, `GET` returns this phone's call
  state. All are no-store. The service lives in `lib/sessions/waiter-call.ts`; the routes stay thin.
- **Rules, enforced in SQL:**
  - the switch is on, and the table exists and is not archived;
  - **one open call per table** (a partial unique index on `table_id` where `status IN ('open','acknowledged')`): a
    second phone calling the same table joins the open call instead of making a new one;
  - a phone may call again **60 s** after its previous call ended;
  - at most **6 calls per table per 30 minutes**.
  These rules matter because a photo of a QR code works from anywhere.
- **The tick** expires calls still `open` after 10 minutes, and closes `acknowledged` ones after 15.
- **Triggers:** an insert writes the `waiter_call` outbox row (push and live signal). Every status change sends the
  session signal with the table id, so staff screens and the guest's phone update at once.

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
- The `instrumentation.ts` listener and immediate delivery.
- `messageFor` for the new kinds.
- `sw.js`: notification options and tap navigation.
- `LISTEN` health checks and the `resync` signal.
- Tests: database tests for each trigger (one row per request, none for joins, no owner row for staff-placed
  lines), the `messageFor` texts (no dish or guest name), and delivery within a second (with a fake push client).

**PR 2: the alert centre, badges and sound.** Fixes A1 to A4, B1, B2, C1, C2, D6 and D7.

- `StaffAlertsProvider` and the shared live connection.
- `/api/staff/attention`.
- The sidebar and header badges, and toasts on other pages.
- The "Sound is off" bar, the new chimes and the test sound.
- The push switch in the header and Settings, with waiters allowed.
- Tests: units for "rings by new id", the badge counts per role, and the audio state machine.

**PR 3: Call a waiter.**

- Migration `038_waiter_calls.sql`: the setting, the table, its indexes and triggers, and the outbox kind.
- The service and routes, and the tick expiry.
- The guest button and its states.
- The Calls strip, the Settings card, and push for owner and waiter.
- Tests: database tests for one open call per table, the cooldown, the per-table limit, the switch, archived
  tables, expiry, first answer wins, and waiter versus owner access; route tests for no-store and no name.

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
- Lock the phone: the push arrives within a few seconds; tapping it opens Orders.
- The iPhone with its ringer switch on silent: does the in-app chime play?
- The guest calls a waiter with ordering on, and again with ordering off from Your picks. The second tap within 60 s is
  refused politely. On my way updates the guest's phone. Owner and waiter both see who is going.
