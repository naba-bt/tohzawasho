# Plan: the business day, closed by hand from the Revenue card

Status: **proposed (2026-12-06), nothing built.** Asked for by the owner. Three pull requests, each shipping alone (section 7). One migration (061), expand-only, behind a switch that is off until the owner is ready.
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

## 4. Design

### 4.1 What a day is

- **The open day** is everything paid since the last close. It has no row of its own: its start is `closed_at` of the latest closed day, or, before the first close, `business_settings.day_tracking_from`, which the migration sets to the start of that Bhutan day so existing payments count as they do now.
- **A closed day** is one row in a new table `business_days`, written once, when it is closed: `opened_at`, `closed_at`, `closed_by`, the **frozen figures** (revenue, cash, bank, GST, service charge, orders), the optional counted cash and a note.
- **Frozen**, because those are the figures that were read out and sent. A later correction of a payment's bank (`payment:correct`) does not rewrite a day already closed; it shows in live analytics only. The Past days list shows the frozen figures.
- **Reopening** the latest closed day deletes its row (the audit record keeps what was closed and who reopened it, section 4.5). The open day's start then falls back to the day before, so the two days merge. Nothing else moves.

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
- Under the card: **"Closed 7 Dec, 3:10 AM by Tashi: Nu. 18,450"**. The owner sees **Reopen** beside it. A **Past days** link lists each closed day: label, hours, figures, who closed it.
- A day left open shows **"Open for 31 hours"** in amber. Nothing blocks: payments keep counting into it.

### 4.3 Who may do what

| Permission | Roles | Notes |
|---|---|---|
| `day:close` | restaurant owner, restaurant admin | Not delegable: the point is that a counter person closes it. |
| `day:reopen` | restaurant owner | Never delegable. The latest closed day only. |

**Dependency to decide (question Q1):** the card lives on the Dashboard, which an admin sees only with the owner's `analytics:view` grant, and that grant also shows every revenue and menu number. Recommended: the owner grants the counter admin the Dashboard as today, and `day:close` is checked on top. The alternative is a small close-only screen, which the owner did not ask for.

### 4.4 Counting and the lock

- **Close** (one transaction): lock the business's settings row `FOR UPDATE`, read the open day's payments, compute the figures with the same `figuresOf` and `cashOf` as the card, insert the row, `closed_at = now()`.
- **A payment in flight must not slip past a close.** Recording a payment takes the same row `FOR SHARE` (in `lib/orders/payment.ts`, under the order lock), so a close waits for payments already running and a payment that starts after the close lands in the new day. Without this a payment could be stamped before `closed_at` yet missing from the frozen figures.
- Closing twice at once: the second finds the settings row locked, then sees a day that has just closed with nothing paid since, and is refused ("Nothing to close yet"). An empty day (no payments) cannot be closed, so a double tap leaves no empty rows.

### 4.5 Audit

Closing and reopening are staff-made, so both are audited (`docs/plans/audit-logging.md`): `day.close` (who, the day's label, hours, revenue, cash, bank, counted cash and difference) and `day.reopen`. Both get an entry in `lib/auth/entry-points.ts` and `lib/audit/coverage.ts`, as every action does.

### 4.6 The rest of the analytics

- **Today and the hourly chart** are the open day. The chart starts at the day's start and runs to now. A bucket key already carries the date, so a chart that crosses midnight needs no new key.
- **Weekly, monthly, yearly and custom** group payments **by business day**, not by clock day: each payment goes to the day whose `[opened_at, closed_at)` holds it, the open day last. A day's **label** (the date it is listed under) is the Bhutan date of its **first payment**, or of `opened_at` when it has none. A night that runs 5 PM to 3 AM is therefore the day it started.
- The day lookup is done once per request in the analytics read (the day rows for the period plus the open day), then each payment is placed by its time. No column is added to `payments`.
- **Before the switch is on, or before any day is closed**, every read behaves as it does today (one open day that began at midnight of the day the feature was enabled).
- **The Transactions page day filter stays on calendar days** in these three PRs (question Q2).

## 5. Data model and migration

### 5.1 Migration 061: business days (PR 1, expand)

```sql
ALTER TABLE public.business_settings
  ADD COLUMN IF NOT EXISTS day_tracking_from timestamptz;
-- existing restaurants: start of today, Bhutan time, so nothing already paid is cut
UPDATE public.business_settings
   SET day_tracking_from = date_trunc('day', now() AT TIME ZONE 'Asia/Thimphu') AT TIME ZONE 'Asia/Thimphu'
 WHERE day_tracking_from IS NULL;

CREATE TABLE IF NOT EXISTS public.business_days (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES public.business_information(id),
  opened_at     timestamptz NOT NULL,
  closed_at     timestamptz NOT NULL,
  closed_by     uuid NOT NULL,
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
```

- A trigger refuses an update, and a delete by anyone but the reopen path (the same append-only idea as `audit_log`, `db/local/057_audit_log.sql`): a closed day is changed only by reopening the latest one.
- The exact column shapes and the reopen guard are fixed in PR 1; the section above is the intent.
- Rollback: the old app never reads these. The table can stay.

### 5.2 The switch

`DAY_CLOSE_ENABLED=true` in the server `.env` (like `TAKEAWAY_ENABLED`, `lib/billing/switches.ts`). Off: no Close day button, and every analytics read behaves as today. On: the card and the day grouping follow the business day.

## 6. Code changes

- `lib/day/service.ts` (new): `readOpenDay`, `closeDay`, `reopenLatestDay`, `listDays`; `lib/actions/day/actions.ts` with the permission checks and cache invalidation (the same tags `invalidateAnalyticsCache` drops).
- `lib/orders/payment.ts`: the shared lock of 4.4.
- `lib/actions/analytics/actions.ts` and `lib/utils/analytics-dates.ts`: range and bucketing by business day when the switch is on.
- `components/dashboard/kpi-cards.tsx`: the button, the line under the card, Reopen; a new `CloseDayDialog` and `PastDays`.
- `lib/auth/permissions.ts`, `permission-labels.ts`, `entry-points.ts`, `audit/coverage.ts`, `audit/events.ts`.

## 7. Pull requests

| PR | Content | Ships alone because |
|---|---|---|
| 1 | Migration 061, `lib/day/*`, permissions, audit entries, the payment lock, tests. No screen. | Nothing calls it. |
| 2 | The Close day button, dialog, last-closed line, Reopen, Past days. The card's number is the open day. | Behind `DAY_CLOSE_ENABLED`; the grouping by day is still calendar days. |
| 3 | Weekly, monthly, yearly, custom and the hourly chart group by business day. | Behind the same switch. |

Release: PR 1, then 2 with the switch off, then try it on TEST Cafe with the switch on, then 3.

## 8. Test plan

Database tests (`npm run test:db`):
1. A close writes one row whose figures equal the card's, with `cash + bank = revenue`, including a mixed split bill.
2. A payment recorded after a close is in the next day; a payment that was running when the close was pressed is either in the closed day's figures or after it, never in neither (two connections).
3. A second close straight after is refused; an empty day cannot be closed.
4. The admin and the owner can close; a waiter, kitchen and bar are refused. Only the owner can reopen, and only the latest day; a day before the latest is refused.
5. Reopening merges the open day back, and the frozen figures of the earlier days are untouched.
6. A closed row cannot be updated or deleted except by reopening.
7. Day grouping: a night that crosses midnight is one day, labelled by its first payment; a week sums days, not clock days.
8. A `payment:correct` after the close leaves the closed day's frozen figures as they were.
9. The coverage and entry-point tests list `closeDay` and `reopenDay`.
10. With the switch off, every analytics figure is exactly what it is today (the existing tests pass unchanged).

Unit tests: the confirmation shows the card's figures and the unpaid-table warning; the button is absent for a waiter; "Open for N hours" appears after a day passes.

Browser check (TEST Cafe, switch on): sell, close at 3 AM by the clock, sell again, see zero and then only the new sale.

## 9. Open questions (a default is given; say if it should differ)

| # | Question | Default |
|---|---|---|
| Q1 | The Dashboard is `analytics:view`, which an admin has only when granted. Is that grant to the counter admin acceptable (he then also sees all revenue and menu analytics), or does the counter admin need a close-only screen? | Grant the Dashboard, as the owner already can. |
| Q2 | Should the Transactions page day filter also follow the business day? | Not in this plan; calendar days. |
| Q3 | A day's label is the date of its first payment. Is that how the owner reads "the sale of the 6th"? | Yes. |
| Q4 | May a day with no payments be closed (a closed bar)? | No: nothing to close; the open day just continues. |
