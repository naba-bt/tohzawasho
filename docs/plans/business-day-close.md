# Plan: the business day, closed by hand from the Revenue card

Status: **proposed (2026-12-06), nothing built; revised after review (naba-bt, #232).** Asked for by the owner. Three pull requests, each shipping alone (section 7). One migration (064: 061 and 062 are taken by #230 and #231 and 063 by #233, so PR 1 uses 064), expand-only, behind a switch that is off until the owner is ready.
Checked against: `development` at `239cfa4` (the dashboard Revenue card with the Cash and Bank app split, #229).

## 1. Goal

A bar trades past midnight, and its hours change from night to night. At the end of a night the person at the counter wants the sale of **that** night, then a clean zero for the next one. Today "today" is the calendar day (00:00 to 23:59, Bhutan time), so a 1 am sale lands on the next day.

A day is therefore **whatever the restaurant says it is**: it starts when the last one was closed and ends when someone closes it. Closing is mandatory and done by hand, from the Revenue card. The app does not send or write a report: the counter person reads the figures off the screen and sends them to the real owner in WhatsApp, as they do now.

## 2. What exists today (checked in the code)

| Thing | Today |
|---|---|
| What "today" is | `getDateRange` in `lib/utils/analytics-dates.ts`: `startOfZonedDay(now)` to `endOfZonedDay(now)`. Weekly, monthly, yearly and custom ranges are cut at midnight the same way. |
| What a sale is | A completed order, placed in the period by `payments.created_at` (`lib/actions/analytics/actions.ts`, `fetchCompletedOrders`). Revenue is `figuresOf(order).net` (money received). One payment row per order, also for a combined payment. |
| The hourly chart | One point per hour from midnight (`fillHourlyRevenue`). |
| Cash and bank | `payments.bank_name`, or the people on `participants_json` for a split bill (#229, `cashOf`). |
| Who sees the Dashboard | `analytics:view`: the owner by default; a restaurant admin or a waiter **only when the owner grants it** (`lib/auth/permissions.ts`, `/owner-dashboard/dashboard` page guard). |
| Other day cuts | The Transactions page day filter (`lib/utils/transactions-query.ts`, `endOfZonedDay`). |
| Closing a day | Nothing. There is no day record. |

## 3. Decisions taken (with the owner, 2026-12-06)

| # | Decision |
|---|---|
| D1 | **No fixed hours.** A business day is not a clock rule. |
| D2 | **Closing is by hand and mandatory.** The restaurant admin (the counter person) closes it; the owner can too. |
| D3 | **The report is not part of the app.** No written report, no WhatsApp button. The admin sends the figures to the real owner in WhatsApp himself. |
| D4 | **The Close day button is inside the Revenue card.** |
| D5 | **Cash is not typed at close.** It is already on every payment (Cash or a bank). An optional "cash counted" box shows any difference, and nothing more. |
| D6 | **Everything belongs to the open day** until it is closed. Orders and payments are never blocked by an unclosed day. |
| D7 | **A closed day is locked.** Only the real owner can reopen it, and only the latest closed day. |
| D8 | **The counter admin gets the Dashboard** (the owner grants `analytics:view`, as the app already allows). He therefore sees every revenue and menu number, not only the Close day button. Decided by the owner on 2026-12-06. No close-only screen. |

## 4. Design

### 4.1 What a day is

- **The open day** is everything paid since the last close. It has no row of its own: its start is `closed_at` of the latest closed day, or, before the first close, `business_settings.day_tracking_from`, which the migration sets to the start of that Bhutan day so existing payments count as they do now.
- **A closed day** is one row in a new table `business_days`, written once, when it is closed: `opened_at`, `closed_at`, `closed_by` and `closed_by_label` (the closer's username or email at that moment), the **frozen figures** (revenue, cash, bank, GST, service charge, orders), the optional counted cash and a note.
- **Frozen**, because those are the figures that were read out and sent. A later correction of a payment's bank (`payment:correct`) does not rewrite a day already closed; it shows in live analytics only. The Past days list shows the frozen figures.
- **Reopening** the latest closed day deletes its row, and in the same transaction writes one row to `business_day_reopens` (section 5.1) that keeps what was closed, who closed it, who reopened it and when. That row is never deleted, so the reopen stays visible after the day's own row is gone. The open day's start then falls back to the day before, so the two days merge. Nothing else moves. The same call drops the cache tags a payment drops (`invalidateAnalyticsCache` in `lib/actions/payment/actions.ts`), so the card and the Past days list (which no longer shows that day) are right on the next read.
- **A correction inside a closed day** (`payment:correct` on a payment the day already holds) is allowed and changes only the live analytics; the closed day's frozen figures stay as they were. This is the same rule as above, written here so nobody expects the day to change.

### 4.1a Money is rounded once, in one place

The card derives bank as revenue minus cash from JavaScript numbers, and `cashOf` shares a split bill's cash by proportion, so the sum can differ by float residue (0.1 + 0.2). The table's `CHECK (cash + bank = revenue)` would then reject a close the counter person cannot retry. So:
- Every figure is rounded to **2 places** by one helper (`roundMoney`), applied to revenue, cash, GST and service charge.
- **Bank is `revenue - cash` computed after rounding**, so the check holds by construction.
- The card shows those same rounded figures, so what is on screen is what is stored.
- A test closes a mixed split bill with awkward cents (thirds, three people) and checks `cash + bank = revenue` and that the close succeeds.

### 4.2 The Revenue card

```
Revenue                              [ Close day ]
Nu. 18,450.00
Cash Nu. 6,200      Bank app Nu. 12,250
Day open since 6 Dec, 5:42 PM
```

- The big number, Cash and Bank app are the **open day** (the card's "Today"; the period picker keeps weekly, monthly, yearly and custom).
- **Close day** shows for `day:close` (the restaurant admin and the owner). A waiter, kitchen and bar never see it.
- Tapping it opens a confirmation with the same figures and the count of bills, an optional **Cash counted** box (shows the difference), and, when tables are still unpaid, a warning that lists them. Those bills count in the next day when they are paid. The button reads **Close day for Nu. 18,450** and there is a Cancel.
- After closing, the card is Nu. 0.00 with a new "Day open since". The closed figures stay on the confirmation until it is dismissed, so they can be read off or screenshotted.
- Under the card: **"Closed 7 Dec, 3:10 AM by Tashi: Nu. 18,450"**. The owner sees **Reopen** beside it. A **Past days** link lists each closed day: label, hours, figures, who closed it. Under it, a **Reopened days** list (owner only) shows each reopen: the day's label, figures and who closed it, then who reopened it and when. A day closed again after a reopen shows as a new day and keeps its earlier reopen entry.
- A day left open shows **"Open for 31 hours"** in amber. Nothing blocks: payments keep counting into it.

### 4.3 Who may do what

| Permission | Roles | Notes |
|---|---|---|
| `day:close` | restaurant owner, restaurant admin | Not delegable: the point is that a counter person closes it. |
| `day:reopen` | restaurant owner | Never delegable. The latest closed day only. It also covers reading the **Reopened days** list, so the list shows only to the owner and no separate read permission exists. |

**Dashboard access (decided, D8):** the card lives on the Dashboard, which an admin sees only with the owner's `analytics:view` grant. The owner grants it to the counter admin in Settings, as today; `day:close` is checked on top. A restaurant admin without that grant has no card, so cannot close the day: the owner gives the grant when he sets the counter admin up. The grant also shows him every revenue and menu number, which the owner accepted.

### 4.4 Counting and the lock

- **Close** (one transaction): lock the business's settings row `FOR UPDATE`, **then** read the clock (`closed_at = clock_timestamp()`), read the open day's payments, compute the figures, insert the row.
- **A payment in flight must not slip past a close, and the stamps are what make it hold.** `payments.created_at` defaults to `timezone('utc', now())`, and `now()` is the time the transaction **started**, not when it commits. Walk through it: a payment starts at 10:00:00 and waits for the order lock; a close starts at 10:00:05, locks, reads, writes `closed_at = 10:00:05` and commits; the payment then inserts with `created_at = 10:00:00`. By time it is inside the closed day, but the frozen figures never counted it, and every later analytics read (which places payments by time) would count it in a day whose frozen figures say otherwise. So both ends are stamped from the real clock **after** the locks are held:
  1. Recording a payment takes the same settings row `FOR SHARE` (in `lib/orders/payment.ts`, after the order lock), and its INSERT sets `created_at = clock_timestamp()` explicitly. A payment that waited for a close therefore always has a time **after** `closed_at`, and lands in the new day.
  2. The close takes `FOR UPDATE` and only then reads `clock_timestamp()`. It waits for payments already holding `FOR SHARE`, and those commit with a time before it, so they are in its figures.
- **The session time zone.** The default `timezone('utc', now())` on a `timestamptz` column is correct only when the session is UTC, while a day boundary is compared as a true instant. Writing `clock_timestamp()` (a true instant) fixes it for new payments. PR 1 checks the session zone of the pool and adds a test that runs the payment and the close from a non-UTC session.
- **Lock order** (to be written next to the LOCK ORDER note in `lib/sessions/service.ts`, so the next person adding a lock sees it): the payment path takes the **order, then the settings row (shared)**; the close takes **only the settings row (exclusive)**. There is no cycle.
- Closing twice at once: the second finds the settings row locked, then sees a day that has just opened. A day with no sales can be closed (the owner wants a record of a day with none), but only after it has been open 5 minutes, so a double tap leaves no empty rows. An empty day takes the date it was closed on as its label.

### 4.5 Audit

Closing and reopening are staff-made, so both are audited (`docs/plans/audit-logging.md`): `day.close` (who, the day's label, hours, revenue, cash, bank, counted cash and difference) and `day.reopen` (who reopened, and the closed day's label, hours, figures and closer). The same facts are also kept in `business_day_reopens`, which the owner can read on screen, so the trail does not depend on reading the audit log. Both get an entry in `lib/auth/entry-points.ts` and `lib/audit/coverage.ts`, as every action does.

### 4.6 The rest of the analytics

- **Today and the hourly chart** are the open day. The chart starts at the day's start and runs to now. A bucket key already carries the date, so a chart that crosses midnight needs no new key.
- **Weekly, monthly, yearly and custom** group payments **by business day**, not by clock day: each payment goes to the day whose `[opened_at, closed_at)` holds it, the open day last. A day's **label** (the date it is listed under) is the Bhutan date of its **first payment**, or of `opened_at` when it has none. A night that runs 5 PM to 3 AM is therefore the day it started.
- The day lookup is done once per request in the analytics read (the day rows for the period plus the open day), then each payment is placed by its time. No column is added to `payments`.
- **Before the switch is on, or before any day is closed**, every read behaves as it does today (one open day that began at midnight of the day the feature was enabled).
- **The Transactions page day filter stays on calendar days** in these three PRs (question Q2).

## 5. Data model and migration

### 5.1 Migration 064: business days (PR 1, expand)

```sql
ALTER TABLE public.business_settings
  ADD COLUMN IF NOT EXISTS day_tracking_from timestamptz NOT NULL DEFAULT now();
-- restaurants that exist now: start of today, Bhutan time, so nothing already paid is cut
UPDATE public.business_settings
   SET day_tracking_from = date_trunc('day', now() AT TIME ZONE 'Asia/Thimphu') AT TIME ZONE 'Asia/Thimphu';
-- a restaurant created later gets its settings row from the insert trigger of migration 015, which does not name
-- this column: the DEFAULT now() is its first open day's start (its creation time)

CREATE TABLE IF NOT EXISTS public.business_days (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES public.business_information(id),
  opened_at     timestamptz NOT NULL,
  closed_at     timestamptz NOT NULL,
  closed_by     uuid NOT NULL,
  closed_by_label text NOT NULL,
  label         date NOT NULL,
  revenue       numeric NOT NULL,
  cash          numeric NOT NULL,
  bank          numeric NOT NULL,
  gst           numeric NOT NULL,
  service       numeric NOT NULL,
  orders        integer NOT NULL,
  counted_cash  numeric,
  note          text,
  CHECK (closed_at > opened_at),
  CHECK (cash + bank = revenue)
);
CREATE UNIQUE INDEX business_days_closed_idx ON public.business_days (business_id, closed_at);

-- one row per reopen, written by the reopen path in the same transaction that deletes the day's row
CREATE TABLE IF NOT EXISTS public.business_day_reopens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES public.business_information(id),
  label         date NOT NULL,
  opened_at     timestamptz NOT NULL,
  closed_at     timestamptz NOT NULL,
  closed_by     uuid NOT NULL,
  closed_by_label text NOT NULL,
  revenue       numeric NOT NULL,
  cash          numeric NOT NULL,
  bank          numeric NOT NULL,
  counted_cash  numeric,
  reopened_at   timestamptz NOT NULL DEFAULT now(),
  reopened_by   uuid NOT NULL,
  reopened_by_label text NOT NULL
);
CREATE INDEX business_day_reopens_idx ON public.business_day_reopens (business_id, reopened_at DESC);
```

- **Names are stored, not only ids** (`closed_by_label`, `reopened_by_label`), filled when the row is written, the same way `audit_log` keeps `actor_label`. Staff accounts can be removed (`removeRestaurantAdmin`); the screen and Past days must still read "closed by Tashi" afterwards, which is when a permanent record matters most. The screen shows the label; the id is kept for lookup.
- `business_day_reopens` is append-only: a trigger refuses any update or delete (same idea as `audit_log`). It copies the closed day's key figures, since the day's own row is deleted by the reopen.

- A trigger refuses an update, and a delete by anyone but the reopen path (the same append-only idea as `audit_log`, `db/local/057_audit_log.sql`): a closed day is changed only by reopening the latest one.
- The figures are stored already rounded (4.1a), so the `cash + bank = revenue` check cannot reject a close on float residue. The exact column shapes and the reopen guard are fixed in PR 1; the section above is the intent.
- Rollback: the old app never reads these. The table can stay.

### 5.2 The switch

`DAY_CLOSE_ENABLED=true` in the server `.env` (like `TAKEAWAY_ENABLED`, `lib/billing/switches.ts`). Off: no Close day button, and every analytics read behaves as today. On: the card and the day grouping follow the business day.

## 6. Code changes

- `lib/day/service.ts` (new): `readOpenDay`, `closeDay`, `reopenLatestDay` (writes the `business_day_reopens` row), `listDays`, `listReopens`; `lib/actions/day/actions.ts` with the permission checks and cache invalidation (the same tags `invalidateAnalyticsCache` drops).
- `lib/orders/payment.ts`: the shared lock of 4.4.
- `lib/actions/analytics/actions.ts` and `lib/utils/analytics-dates.ts`: range and bucketing by business day when the switch is on.
- `components/dashboard/kpi-cards.tsx`: the button, the line under the card, Reopen; a new `CloseDayDialog` and `PastDays`.
- `lib/auth/permissions.ts`, `permission-labels.ts`, `entry-points.ts`, `audit/coverage.ts`, `audit/events.ts`.

## 7. Pull requests

| PR | Content | Ships alone because |
|---|---|---|
| 1 | Migration 064 (both tables), `lib/day/*`, permissions, audit entries, the payment lock, tests. No screen. | Nothing calls it. |
| 2 | The Close day button, dialog, last-closed line, Reopen, Past days, Reopened days. The card's number is the open day. | Behind `DAY_CLOSE_ENABLED`; the grouping by day is still calendar days. |
| 3 | Weekly, monthly, yearly, custom and the hourly chart group by business day. | Behind the same switch. |

Release: PR 1, then 2 with the switch off, then try it on TEST Cafe with the switch on, then 3.

## 8. Test plan

Database tests (`npm run test:db`):
1. A close writes one row whose figures equal the card's, with `cash + bank = revenue`, including a mixed split bill.
2. A payment recorded after a close is in the next day. **Two connections:** a payment that **started before** the close and finishes after it gets a time after `closed_at` and is in the next day; a payment that finishes before the close is in the closed day's figures. Never in a closed day's time range but missing from its figures. Run once from a non-UTC session.
3. A second close straight after is refused; an empty day closes only after it has been open 5 minutes, and is labelled with the date it closed.
4. The admin and the owner can close; a waiter, kitchen and bar are refused. Only the owner can reopen, and only the latest day; a day before the latest is refused.
5. Reopening merges the open day back, and the frozen figures of the earlier days are untouched.
6. A closed row cannot be updated or deleted except by reopening.
7. Day grouping: a night that crosses midnight is one day, labelled by its first payment; a week sums days, not clock days.
8. A `payment:correct` after the close leaves the closed day's frozen figures as they were.
9. The coverage and entry-point tests list `closeDay` and `reopenDay`.
10. A close of a mixed split bill with awkward cents succeeds and stores `cash + bank = revenue`.
11. With the switch off, every analytics figure is exactly what it is today (the existing tests pass unchanged).

Unit tests: the confirmation shows the card's figures and the unpaid-table warning; the button is absent for a waiter; "Open for N hours" appears after a day passes.

Browser check (TEST Cafe, switch on): sell, close at 3 AM by the clock, sell again, see zero and then only the new sale.

## 9. Open questions (a default is given; say if it should differ)

Q1 (Dashboard access for the counter admin) is closed: see D8.

| # | Question | Default |
|---|---|---|
| Q2 | Should the Transactions page day filter also follow the business day? | Not in this plan; calendar days. |
| Q3 | A day's label is the date of its first payment. Is that how the owner reads "the sale of the 6th"? | Yes. |
| Q4 | May a day with no payments be closed (a closed bar)? | No: nothing to close; the open day just continues. |
