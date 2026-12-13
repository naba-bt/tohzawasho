# Plan: subscriptions, with two plans (Basic and Premium)

**Status: for review (2026-12-13). Nothing is built.** Written from the code on `development` at `1f50da1` (after PR #247).
Development starts only after this plan is reviewed and agreed.

---

## 0. How to review this plan

This document decides how a restaurant subscribes, pays and gets exactly what it paid for. It touches sign-up, every
permission check, the guest menu, staff sign-in, the daily jobs and two new pages, so please read it with your own area in mind:

- **Ordering, stations, guest sessions** (sections 9.4 to 9.7): what happens to an open table, a running kitchen screen
  and a guest mid-order when a restaurant is downgraded or its subscription runs out.
- **Auth and permissions** (sections 9.1, 9.2, 12.4, 12.5): the plan check inside `requirePermission`, staff sign-in, delegated grants.
- **Billing and money** (sections 6, 7, 8): invoice rules, late, partial and wrong payments, upgrades.
- **Database and jobs** (section 12): the tables, the trigger, the daily job, caching.

Every rule marked **Decided** was agreed with the product owner on 2026-12-12 or 2026-12-13. Rules marked
**Proposed** are this plan's recommendation and are open to challenge. Section 17 lists what is still open.

Comment on a line in the PR, or **Request changes** if something must be reworked before development.

---

## 1. Goal and scope

A restaurant subscribes to **Basic** or **Premium**, pays our **invoice**, and gets exactly that plan's features for the
period it paid for. When the period ends it is reminded, gets **7 days of grace**, and then loses access until it pays.
The restaurant owner and the super admin both see the plan, the dates and the invoices on a **Billing** page.

**In scope**

- Two plans with a fixed feature split, enforced on the server, the screens and the guest pages.
- A 2-month free trial of Premium for every new restaurant.
- Invoices issued by us, paid by bank transfer, bank app or cash, recorded by a super admin.
- A lifecycle: trial, active, due soon, grace, expired. A banner and emails before expiry.
- Upgrades (charged at once, pro-rata), downgrades and period changes (at the next renewal), cancellation.
- Billing pages for the owner and the super admin, a printable invoice.
- Moving the two live restaurants onto plans.

**Out of scope (later, if ever)**

- A payment gateway or automatic card or bank charges. Built so a gateway can call the same "record payment" later.
- Discount codes and coupons (the super admin's "Extend" covers one-off favours).
- Several branches under one subscription (today one owner has exactly one business: `business_information.user_id` is unique).
- Refund automation (refunds are a manual decision, section 7.8).
- GST on our invoices (the company is not GST-registered; section 7.2 keeps room for it).

---

## 2. The plans and prices

| | Basic | Premium |
|---|---|---|
| For | A restaurant that wants a QR menu and a way to call a waiter | A restaurant that runs orders, payments and staff on the system |
| Menu setup | Unlimited | Unlimited |
| Tables and QR codes | Unlimited | Unlimited |
| Guests | Read the menu, call a waiter | Read the menu, call a waiter, order from their own phone |
| Staff accounts | None (owner only) | Waiter, kitchen, bar, restaurant admin |
| Orders, payments, transactions, reports | No | Yes |
| Activity log, Close day | No | Yes |

**Prices (Decided 2026-12-12).** Prices are exclusive of GST; no GST is charged while the company is not registered.

| | Monthly | 12 months at monthly | Yearly | Yearly saves | Works out to |
|---|---|---|---|---|---|
| Basic | Nu. 480 | Nu. 5,760 | **Nu. 4,890** | Nu. 870 (15.1%) | about Nu. 408 a month |
| Premium | Nu. 1,480 | Nu. 17,760 | **Nu. 14,960** | Nu. 2,800 (15.8%) | about Nu. 1,247 a month |

**Limits (Decided).** None. Dishes, categories, tables, QR codes and staff accounts are unlimited in both plans.

**The rule for new features (Decided).** If it is not in Basic, it is in Premium. A feature added later is Premium unless we
decide otherwise, and the code enforces this (section 12.4: an unclassified permission does not compile).

---

## 3. Feature matrix

### Menu and QR codes

| Feature | Basic | Premium |
|---|---|---|
| Restaurant sign-up, approval by us, first-login setup (business info, opening hours, logo, cover) | ✓ | ✓ |
| Menu setup: categories, dishes, sizes, photos, veg / non-veg, food / drink, templates | ✓ | ✓ |
| Hide a dish, mark a dish sold out | ✓ | ✓ |
| Tables with a QR code each; download, customise the QR card, replace a QR, archive a table | ✓ | ✓ |
| Guest menu page (browse, search, filter) and the restaurant's view-only menu link | ✓ | ✓ |
| Setup guide, Profile | ✓ | ✓ |
| **Billing page** | ✓ | ✓ |

### Calling a waiter

| Feature | Basic | Premium |
|---|---|---|
| Guest **Call a waiter** button (the owner's switch, independent of guest ordering) | ✓ | ✓ |
| Calls listed on the owner's **Tables page** with **Done**, plus the bell and repeating alarm on every owner page | ✓ | ✓ |
| Calls also listed on the Orders page for waiters | – | ✓ |
| Push alerts to phones | – | ✓ |

### Staff and access

| Feature | Basic | Premium |
|---|---|---|
| Owner account, sign-in (password or Google), password reset | ✓ | ✓ |
| Staff accounts (waiter, kitchen, bar), username sign-in, each role confined to its screens | – | ✓ |
| Restaurant admin, and permissions the owner hands out | – | ✓ |

### Service, guests ordering, money and reports

| Feature | Basic | Premium |
|---|---|---|
| Orders page, per-dish status, serve, undo, switch table, cancel, next group at a table | – | ✓ |
| Kitchen and bar screens | – | ✓ |
| Take away (staff and guest) | – | ✓ |
| Guests ordering from their phones (shared list, join, first order accepted, rounds, limits, pause) | – | ✓ |
| Record payment, split, combine tables, discounts, write-offs, payment QR, receipts | – | ✓ |
| GST and service charge settings for the restaurant's own bills | – | ✓ |
| Transactions page, Dashboard and every report, Close day | – | ✓ |
| Activity log, sign-ins and refusals | – | ✓ |

**Waiter calls in Basic (Decided 2026-12-12).** The call reaches the owner through the bell and alarm and through the calls
list on the **Tables page** (the existing `CallsStrip`). In Premium the list also stays on the Orders page, because waiters,
kitchen and bar can open only that page (`proxy.ts`). See 9.3 for the technical catch.

---

## 4. Terms used in this plan

| Term | Meaning |
|---|---|
| **Subscription** | One per restaurant (business). Holds the plan, the period and `paid_until`. |
| **Plan** | `basic` or `premium`. |
| **Period** | `monthly` or `yearly`: how long one invoice covers. |
| **`paid_until`** | The last **billing day** the restaurant has paid for (or the last day of its trial). |
| **Billing day** | A calendar day in Bhutan that starts at **04:00 Asia/Thimphu**, not midnight (section 5.2). |
| **Effective plan** | What the restaurant actually gets right now: `premium`, `basic`, or `none` (expired). Worked out, never typed in. |
| **Invoice** | A bill from us to a restaurant for one period, an upgrade, or a correction. |
| **Pending change** | A plan or period the owner chose that starts at the next renewal. |

---

## 5. The subscription lifecycle

### 5.1 States

The state is **worked out from the dates every time it is needed**, never stored and flipped by a job. If the daily job
does not run for a day, nobody gets free access and nobody is locked out early.

| State | When (in billing days) | Effective plan | Owner sees | Staff see | Guests see |
|---|---|---|---|---|---|
| **Trial** | before the first paid period, more than 7 days from its end | Premium | Billing: "Free trial of Premium until 14 Feb", plan choice card | normal | normal |
| **Active** | `paid_until` is more than 7 days away | the plan | nothing special | normal | normal |
| **Due soon** | the last 7 days up to and including `paid_until` (also the trial's last 7 days) | the plan | amber banner on every page, email | normal | normal |
| **Grace** | 1 to 7 days after `paid_until` | the plan | red banner with days left, email | normal | normal |
| **Expired** | more than 7 days after `paid_until` | none | only Billing and Profile; a full-page "Your subscription has ended" | sign-in refused | "This menu is not available right now" |

**Decided:** 7 days of grace; banner and email 7 days before expiry; guests see "not available" once expired.

### 5.2 Time and dates

- **Bhutan time.** Every date is an Asia/Thimphu date. The server runs in UTC, where midnight is 06:00 in Bhutan; using
  UTC dates would flip states mid-morning. One helper, `billingToday()`, is the only source of "today".
- **The billing day starts at 04:00, not midnight. (Proposed.)** A restaurant serving dinner past midnight is never cut off
  mid-service when its grace ends; access stops at 4 am, when nearly every restaurant is closed. (The Close day feature
  already shows that some restaurants trade past midnight.)
- **Months.** A monthly period from 15 Jan covers 15 Jan to 14 Feb. Postgres month arithmetic clamps to the month end:
  a period starting 31 Jan ends 27 Feb (31 Jan + 1 month = 28 Feb, minus 1 day), and the next starts 28 Feb. The day of the
  month can drift after a short month; this is accepted and keeps the rule simple and predictable.
- **Years.** A yearly period from 29 Feb 2028 ends 27 Feb 2029, by the same rule.
- **Trial.** 2 months from the day it starts, by the same month rule.

### 5.3 A timeline example (monthly Premium)

| Billing day | What happens |
|---|---|
| 8 Mar | Invoice for 15 Mar to 14 Apr issued; amber banner starts; "due in 7 days" email |
| 14 Mar | `paid_until`; last day of the paid period |
| 15 Mar | Grace day 1; red banner "7 days left"; "your plan has ended" email |
| 21 Mar | Grace day 7; last day with access |
| 22 Mar, 04:00 | Expired; owner sees Billing only; staff signed out; guests see "not available"; "access stopped" email |
| 25 Mar | Payment recorded. Within 30 days of expiry, so the period still runs 15 Mar to 14 Apr (section 7.5). Everything returns at once. |

---

## 6. Flows

### 6.1 A new restaurant (Decided: approve first, 2-month Premium trial)

1. **Sign up.** Unchanged. The owner does not choose a plan. The landing page shows the plans and prices.
2. **Approval.** The super admin approves on Pending registrations, as today. The approval email now also says
   "You get 2 months of Premium free from the day you finish setting up."
3. **First sign-in and setup.** The owner completes `/information-setup` as today. **Creating the business starts the trial**
   (Proposed: from setup, not from approval, so an owner who sets up two weeks after approval still gets two full months).
   A database trigger creates the subscription in the same insert (section 12.2), so no business can ever exist without one.
4. **Using everything.** Premium for 2 months. The Billing page shows "Free trial of Premium until 14 Feb" and a card
   **Choose your plan for after the trial** (Basic or Premium, monthly or yearly, with prices and what each includes).
5. **7 days before the trial ends:** the daily job issues invoice 1 for the chosen plan, starts the amber banner and queues
   the email. **If the owner has not chosen, invoice 1 is Premium monthly** (what they have been using), and the banner
   says they can still change it. Choosing a different plan while invoice 1 is unpaid voids it and issues the right one.
6. **Choosing Basic** shows exactly what will go away (staff accounts, orders, payments, reports, activity log) and asks
   to confirm. Basic starts on the first paid day (section 6.6 for what happens to staff and open orders).
7. **Paying and recording** as in 6.3.
8. **Not paying:** grace, then expired, like any renewal.

**One trial per restaurant (Proposed).** The trial belongs to the business. A rejected signup deletes the user (today's
behaviour), so no subscription exists for it. Someone who signs up again with a new email gets a new business and a new
trial; the super admin can spot repeats at approval (same phone number or licence) and approve with **no trial**
(a checkbox on approval that sets the trial to zero days, so invoice 1 is issued at once, due in 7 days).

### 6.2 An owner who was approved but never finished setup

No business exists yet, so no subscription and no trial. Nothing is billed. The super-admin Restaurants page already lists
these as "setup pending" (`setupComplete: false`); the Billing page lists them as **Not started**.

### 6.3 Paying an invoice

1. The restaurant pays our bank account (or in cash to us), quoting the invoice number.
2. The super admin opens **Billing → the restaurant → the invoice → Record payment**: date paid, method, journal number
   (required for bank payments, like the restaurant's own payments), amount.
3. In one transaction: the invoice becomes **Paid**, the subscription's `paid_until` and plan are updated, an audit event is
   written, a "payment received" email is queued, and the restaurant's caches are dropped (section 12.8).
4. The owner's Billing page shows **Paid** at once and the banner disappears.

### 6.4 Renewal

- 7 billing days before `paid_until`, the daily job issues the renewal invoice for the next period, using the pending
  plan or period if the owner chose one, otherwise the current ones. **At most one open renewal invoice** per restaurant.
- Recording its payment extends `paid_until` by one period **from the old `paid_until`**, so paying a few days late
  gives no free days and paying early loses none.

### 6.5 Upgrade: Basic to Premium (Decided: charge the difference, upgrade at once)

1. The owner presses **Upgrade to Premium** on Billing (or the super admin does it for them).
2. An **upgrade invoice** is issued at once for the days left in the current period:
   `charge = round((premium_price − basic_price) × days_left ÷ days_in_period)` for the same period type
   (monthly or yearly), rounded to the ngultrum, where `days_left` counts today.
   Example: yearly Basic, 9 months left of 12: about Nu. 11,220 − Nu. 3,670 = **about Nu. 7,550**.
3. Premium unlocks the moment that invoice's payment is recorded. `paid_until` does not move.
4. If the owner also wants to change the period (Basic monthly to Premium yearly), the upgrade is done as a **new period
   starting today**: invoice = full new price − credit for the unused Basic days. `paid_until` becomes the new period's end.
5. If a renewal invoice is already open (the last 7 days), it is voided and reissued for Premium, and the upgrade charge
   covers only the days left before it.
6. An unpaid upgrade invoice changes nothing. It can be cancelled by the owner (voided) and never blocks renewal.

### 6.6 Downgrade: Premium to Basic (Proposed: at the next renewal)

- The owner chooses Basic on Billing; it becomes the **pending change**, shown as "Basic from 15 Apr". No refund for the
  rest of the Premium period. It can be undone until that day.
- The renewal invoice is for Basic.
- **On the first Basic day** (when that invoice is paid, or the trial ends with Basic chosen):
  - Staff accounts are **kept but cannot sign in**; their sessions are ended at once (as suspending does today).
    Re-upgrading brings the same accounts back with the same usernames and passwords.
  - Guest ordering stops. Its setting is kept, so it returns as it was after an upgrade.
  - Push subscriptions of staff devices stay stored but no notifications are sent (section 9.8).
  - Orders, payments, transactions, the activity log and reports are **kept** and come back after an upgrade.
- **Open work on the day of the switch (Proposed).** If the restaurant still has an unpaid order, an open guest table visit
  or unanswered requests at 04:00 on the first Basic day, the switch waits one more day and the owner's banner says
  "Close your open tables to finish moving to Basic." It is retried each night; after 3 nights the switch happens anyway,
  and the open orders stay in the database, visible again after an upgrade.

### 6.7 Changing the period (monthly ↔ yearly)

At the next renewal, as a pending change. The renewal invoice is for the new period. (Combined with an upgrade, see 6.5 step 4.)

### 6.8 Cancelling (Proposed)

- The owner presses **Cancel subscription** on Billing and confirms. Nothing changes until `paid_until`: no renewal invoice
  is issued and no reminder emails are sent, only one "your subscription ends on …" note.
- After `paid_until` there is **no grace** for a cancelled subscription; it goes straight to Expired.
- The owner can undo the cancellation any time before `paid_until`, or simply pay again later (6.9).
- **No refunds** for the unused part of a period (Proposed; see question 17.3).

### 6.9 Coming back after expiry

- Data is kept (section 10). The Billing page shows the last unpaid invoice and "Pay to reopen".
- **Within 30 days of expiry (Proposed):** paying the existing invoice restores access; the period is the invoice's
  period, so the restaurant pays for the days it was locked out. This stops "let it lapse each month and pay late".
- **More than 30 days after expiry:** the old invoice is voided and a new one issued with a period **starting on the
  payment day**, so a restaurant returning after months does not pay for months it could not use.
- Either way, the same QR codes work again within seconds of the payment being recorded.

### 6.10 Suspension and subscriptions

Suspension already exists (Restaurants page → Suspend: the owner's status becomes `rejected` and they are signed out). It is
a platform decision, separate from billing:

- Suspension **does not pause** the subscription clock (Proposed). If we suspend a restaurant by mistake, the super admin
  uses **Extend** to give the days back.
- A suspended restaurant gets no billing emails or new invoices while suspended (it cannot sign in to pay).
- Reinstating does not change the subscription.

### 6.11 The super admin acting on a restaurant's behalf

The super admin can: choose the plan or period for the owner, upgrade (issuing the upgrade invoice), **Extend** by any number
of days with a reason, issue a correction invoice, void an invoice with a reason, and reverse a payment (7.6). Every action
is audited with who did it and why.

---

## 7. Invoices and payments

### 7.1 Numbering

`TZS-YYYY-NNNN` (for example `TZS-2027-0012`): one sequence per calendar year, taken under a row lock so two invoices
never share a number, never reused. Gaps are possible only if a transaction fails after taking a number; that is accepted.

### 7.2 Contents

- Our company name, address, TPN and bank account(s) (**to be supplied by the owner**, kept in one config file).
- The restaurant: business name, owner name, phone, email, location.
- Invoice number, issue date, due date.
- One line per item: "Premium, monthly, 15 Mar 2027 to 14 Apr 2027 … Nu. 1,480.00"; an upgrade line; a credit line.
- Total. **No GST line** while the company is not GST-registered. The invoice table stores `gst_rate` and `gst_amount`
  (both 0) from the start, so registering later needs no database change.
- How to pay: bank details and "Quote TZS-2027-0012 as the reference".
- When paid: "Paid on 12 Mar 2027 by BoB mBoB, journal 1234567".
- Currency formatted as `Nu. 0.00`, as everywhere else.

### 7.3 Statuses

`unpaid → paid` or `unpaid → void`. A paid invoice is never edited. A mistake on a paid invoice is handled by reversing the
payment (7.6) and voiding. Invoices are **never deleted**.

### 7.4 Due date

Renewal invoices are due on `paid_until` (issued 7 days before). Upgrade and correction invoices are due 7 days after issue.
The due date is shown, but **access depends only on `paid_until` and grace**, never on an invoice's due date.

### 7.5 Late payment

Covered in 6.4 and 6.9: within grace or within 30 days of expiry, the period continues from the old `paid_until`;
later, a new period starts on the payment day.

### 7.6 Wrong or reversed payments

- **Recorded on the wrong restaurant or invoice:** **Reverse payment** (super admin, with a reason). The invoice goes back to
  Unpaid and `paid_until` goes back to the value saved with the payment. Allowed only if no later payment depends on it.
- **Amount different from the total (Proposed):** the super admin can record only the full total. A part payment is held
  outside the system until the rest arrives (it is rare at these amounts); an overpayment is noted in the payment's note.
  No credit balance is kept in version 1.

### 7.7 Methods

Bank transfer and the Bhutanese bank apps (the existing `BANK_OPTIONS` list), and Cash. A journal number is required for
everything except Cash, which gets a receipt number we write by hand.

### 7.8 Refunds (Proposed)

None by default. If we decide to refund (for example a double payment), the super admin reverses the payment and the money
is returned outside the system; the reversal reason records it.

### 7.9 Printing

An A4 invoice page, built like the existing receipt page (`/receipt/[paymentId]`): printable, and savable as PDF from
the browser's print dialog. No PDF library. The owner can open only their own restaurant's invoices; the super admin can
open any.

---

## 8. The Billing pages

### 8.1 Owner: `/owner-dashboard/billing`

In the sidebar's **Restaurant** group, for the owner, and for a restaurant admin only if the owner grants it (Premium only,
since Basic has no admins). Available in every state, and the only page apart from Profile while expired.

- **Current plan card:** Basic or Premium, monthly or yearly, "Paid until 14 Apr", state badge (Trial, Active,
  Due soon, Grace, Expired) and days left.
- **Trial card:** "Choose your plan for after the trial" (6.1).
- **What's included:** the plan's features; for Basic a short "Premium adds …" list and **Upgrade**.
- **Change plan or period:** Upgrade (6.5), Switch to Basic (6.6), Switch to yearly or monthly (6.7). Each shows the
  effect and the date it starts before confirming.
- **Cancel subscription** (6.8).
- **Invoices:** number, what it covers, amount, due date, status, View / Print.
- **How to pay:** our bank details, "quote the invoice number".

Naming note: Settings already has a group called **Billing** (Tax and charges, Payment QR) for the restaurant's own bills.
Proposed: rename that Settings group to **Checkout** so "Billing" means only our subscription.

### 8.2 Super admin: `/super-admin-dashboard/billing`

- **Summary cards:** on trial, due in the next 7 days, in grace, expired, collected this month.
  The `TEST` restaurants (business name starting with TEST, `docs/test-restaurant.md`) are left out of every count.
- **Restaurants table:** restaurant, plan, period, state, paid until, open amount, pending change. Filters by state and plan.
  A badge in the sidebar counts restaurants with a pending change or an unpaid invoice due in 3 days.
- **One restaurant:** subscription, invoices, payments, pending change, history, and the actions in 6.11.
- **Platform admins:** see the page (`platform:billing.view`); recording payments and the other actions need
  `platform:billing.manage`, which the super admin can grant them like `restaurant:suspend` today.

The existing **Restaurants** page gets a Plan column and a link to the restaurant's billing.

### 8.3 The banner

Shown in `app/owner-dashboard/layout.tsx` beside the existing `GoogleLinkBanner`, to the owner and a restaurant admin.
Not to waiters, kitchen or bar (a reminder about money does not belong on a kitchen screen).

| State | Banner |
|---|---|
| Trial, last 7 days | "Your free trial ends on 14 Feb. Choose your plan and pay invoice TZS-… to keep using Toh Zawa Sho." |
| Due soon | "Your plan renews on 15 Mar. Pay invoice TZS-… (Nu. 1,480.00)." |
| Grace | "Your plan ended on 14 Mar. Pay within N days to keep access." (red) |
| Pending downgrade blocked | "Close your open tables to finish moving to Basic." |
| Cancelled | "Your subscription ends on 14 Mar." |

The banner can be hidden for the day but comes back the next day. It links to Billing.

### 8.4 The expired screen

An owner who signs in while expired lands on Billing with a full-width notice: "Your subscription ended on 21 Mar.
Your menu, tables and records are safe. Pay invoice TZS-… to reopen." Every other owner page redirects here.

---

## 9. What happens to each part of the system

### 9.1 Permissions (server)

Every business permission is classified as **always** (needed even when expired), **basic** or **premium**
(section 12.4). The check runs inside `requirePermission`, so the ~125 existing call sites need no change.

| Permission | Plan |
|---|---|
| `billing:view` (new), `billing:manage` | always (owner) |
| `menu:view`, `menu:edit`, `table:manage`, `qr-card:edit` | basic |
| `waiter-call:answer`, `waiter-call:configure` (new, split from `settings:manage`) | basic |
| `push:receive` | premium |
| `settings:manage`, `finance-settings:manage` | premium |
| `analytics:view`, `day:close`, `day:reopen` | premium |
| `staff:manage`, `restaurant-admin:manage`, `permissions:delegate` | premium |
| `audit:view`, `account-audit:view`, `access-log:view` | premium |
| `order:*`, `station:*`, `session:*` | premium |
| `payment:*`, `receipt:view` | premium |

Platform permissions (`platform:*`, `signup:review`, `restaurant:*`) are never plan-checked: platform staff have no business.

Profile (business info, logo, hours, account) is not guarded by a permission today: `lib/actions/profile/actions.ts`
resolves the owner's own business (`getOwnedBusinessId`). It is left that way, so Profile works in every state.

### 9.2 Delegated permissions

An owner can grant extra permissions to a restaurant admin or a waiter (`business_role_permissions`). In Basic those roles
cannot sign in, so grants have no effect, but they are **kept**, and come back after an upgrade. The permissions page is
Premium. `assertEntitled` (the re-check inside money transactions) also checks the plan, so a request that started just
before a downgrade cannot record a payment after it.

### 9.3 Waiter calls in Basic: a catch

The bell and alarm on every owner page get calls from `/api/staff/attention` and the live stream `/api/orders/stream`.
**Both require `order:view`**, which is Premium. Without a change, a Basic owner would get no alarm. Plan:

- `/api/staff/attention` accepts `waiter-call:answer` too. For a Basic restaurant it returns only calls (no orders,
  no requests).
- The stream likewise sends only call events to a Basic restaurant.
- `CallsStrip` on the Tables page uses the same data. PR 0 adds it.

### 9.4 Staff sign-in and running screens

- Staff sign-in (password and Google) is refused for a Basic or expired restaurant with a clear message:
  "Your restaurant's plan does not include staff accounts" or "Your restaurant's subscription has ended. Ask the owner."
- On the switch to Basic or to Expired, staff sessions are deleted in the same transaction as the change, like suspension
  does. For expiry, which has no write, the daily job ends staff sessions of restaurants that expired since its last run;
  until then (at most a minute after 04:00, since the tick runs every minute) any action they try is refused by the plan check anyway.
- Open live streams: the orders stream already ends when a session ends (`app/api/orders/stream/route.ts` re-checks on its
  tick), so kitchen screens drop to the sign-in page.
- The installed staff app (Home Screen) shows the sign-in page with the same message.

### 9.5 Guest pages (`/t/[token]`, `/menu/...`)

- **Basic:** menu and waiter call. No order button even if `customer_ordering_enabled` is true; the guest endpoints
  (`/api/t/[token]/*`) refuse ordering, joining and takeaway.
- **Expired:** "This menu is not available right now" and nothing else: no menu, no ordering, no waiter call.
- The decision is made in one function that combines the settings with the effective plan, used by the page and by every
  guest endpoint. It goes into `getOrderingState` (`lib/menu/availability.ts`), which open menus already poll every few
  seconds, so an open menu learns within seconds.
- The guest menu page is cached for 15 minutes. Every subscription change drops the `menu-${businessId}` tag and calls
  `invalidateAvailability`, like `setRestaurantCustomerOrdering` does today. For expiry (no write), the daily job drops
  the caches of restaurants that expired since its last run.

### 9.6 Guests mid-visit

- **Upgrade:** nothing interrupted.
- **Downgrade:** waits for open visits (6.6).
- **Expiry:** happens at 04:00, when guests are rare. A guest with an open visit then sees "not available"; the visit's
  orders stay in the database. (A restaurant has had 14 days of banners before this.)

### 9.7 Orders, stations, payments and reports in Basic and when expired

Not reachable (server refuses, sidebar hides). Nothing is deleted. Business days and Close day stop; when Premium returns
the dashboard shows the gap as days with no sales. Close day and its lock rules are not touched by this work.

### 9.8 Push notifications

The outbox worker (`lib/jobs/outbox.ts`) skips devices of restaurants whose effective plan is not Premium, and marks those
rows as dropped so they do not retry forever. Subscriptions on the devices are kept.

### 9.9 Settings page

- Basic: only the **Call a waiter** card (and Profile, Billing elsewhere).
- Premium: as today.
- The super admin's **Customer ordering** switch on the Restaurants page stays, but is disabled with "Premium only" for a
  Basic restaurant; it remembers its value.

### 9.10 Sidebar

`lib/owner/pages.ts` builds every sidebar list (`ownerNavGroups`, `adminNavGroups`, `staffNavGroups`). One filter by
effective plan hides Orders, Dashboard, Staff, Transactions and Activity for Basic, and everything except Billing and
Profile when expired.

**Where people land.** Today an owner's home is `/owner-dashboard`, the Dashboard (`RESTAURANT_HOME` in
`lib/auth/routing.ts`, used by `landingPath` for every sign-in method), and a refused page sends people to
`/owner-dashboard/order` (`lib/auth/page-guard.ts`). Both are Premium pages, so both become plan-aware
(**Decided 2026-12-13**): a Basic owner lands on, and is sent back to, **Tables**, where the waiter calls are listed;
an expired owner on **Billing**; Premium is unchanged. A new restaurant is on the Premium trial, so this applies from the
day it moves to Basic.

### 9.11 Setup guide

The guide (`/owner-dashboard/guide`) shows Premium sections with a "Premium" label and an Upgrade link in Basic, instead of
hiding them, so owners can see what they would get.

### 9.12 Images and uploads

`app/api/upload-image/route.ts` still uses an older `requireRole` for some uploads. It moves to `menu:edit` /
profile permissions first, so logo and dish photo uploads follow the plan rules like everything else.

### 9.13 Invites

Restaurant-admin invites (`restaurant-admin:manage`) are Premium. An invite sent before a downgrade can be accepted
only if the plan allows it at the moment of acceptance.

### 9.14 Super-admin pages

Never plan-checked. The Restaurants page shows the plan; the platform dashboard can show plan counts.

---

## 10. Data during downgrade and expiry

**Nothing is deleted** by any plan or subscription change. Menu, tables, QR codes, staff accounts, grants, orders,
payments, receipts, business days, audit log and push subscriptions all stay. The audit log keeps its normal retention
(24 months). Proposed: an expired restaurant's data is kept **indefinitely** until the owner asks for deletion
(question 17.4).

---

## 11. Emails and notices

Sent from a queue (`billing_notices`) by the once-a-minute tick, like invites (`invite_deliveries`,
`lib/auth/invite-delivery.ts`): written in the same transaction as the change or by the daily job, claimed with a lease,
retried with a growing wait, never sent twice (`unique (business_id, kind, for_paid_until)`).

| Email | When | To |
|---|---|---|
| Trial started | business created | owner |
| Invoice issued | any invoice | owner |
| Due in 7 days | with the renewal invoice | owner |
| Plan ended (grace starts) | first grace day | owner |
| Access stopped | first expired day | owner |
| Payment received | payment recorded | owner |
| Subscription cancelled / ends on … | cancel pressed | owner |
| Pending change requested | owner chooses a change | our support address (`SUPPORT_EMAIL`) |

- Templates live in a new file `lib/email/billing.ts`, calling the existing `sendEmail`. The SMTP setup in
  `lib/email/service.ts` is **not** touched.
- **Email sending is paused until the new sender exists.** The banner is the reminder that works from day one. Queued
  emails older than 3 days are dropped instead of sent late (a "due in 7 days" mail arriving after expiry is wrong).
- Owners who sign in only with Google still have their email on the account, so they receive the same mails.

---

## 12. Technical design

### 12.1 What the code already gives us

- `requirePermission` / `requirePermissionForRoute` (`lib/auth/roles.ts`) guard almost every action and API route by a
  named permission (`lib/auth/permissions.ts`), so one plan check there covers almost the whole system.
- `assertEntitled` (`lib/auth/entitlement.ts`) re-checks a permission inside money transactions.
- `requirePagePermission` (`lib/auth/page-guard.ts`) guards pages. `proxy.ts` reads no database and stays that way.
- `getCurrentUserContext` (`lib/auth/business.ts`) is cached per request and resolves the business.
- Per-restaurant platform switches with audit: `setRestaurantCustomerOrdering` (`lib/actions/admin/actions.ts`,
  `restaurant:features.manage`).
- Suspension with session removal in one transaction (`app/api/admin/restaurants/route.ts`).
- Daily jobs claimed in SQL (`lib/jobs/housekeeping.ts`, `claim_housekeeping`) and the every-minute tick (`lib/jobs/tick.ts`).
- A reliable email queue pattern (`invite_deliveries`).
- The audit log with a coverage test (`lib/audit/coverage.ts`) that fails when a new write is not classified.
- `signup_requests.reviewed_at` records approval time.

### 12.2 Database (one expand-only migration, `065_subscriptions.sql` or the next free number)

```text
subscriptions                    one row per business, created by a trigger
  business_id        uuid PK → business_information(id) ON DELETE CASCADE
  plan               text  'basic' | 'premium'
  period             text  'monthly' | 'yearly'
  paid_until         date  last billing day paid for (or last trial day)
  trial_ends_on      date  null when there was no trial
  grace_days         int   default 7
  pending_plan       text  null | 'basic' | 'premium'      -- starts at the next renewal
  pending_period     text  null | 'monthly' | 'yearly'
  cancelled_at       timestamptz null
  downgrade_blocked_since date null                        -- 6.6 open-work retry
  created_at, updated_at

subscription_invoices            never deleted; paid or void, never edited after
  id uuid PK, number text UNIQUE ('TZS-YYYY-NNNN'), business_id
  kind               'trial_end' | 'renewal' | 'upgrade' | 'correction'
  plan, period, covers_from date, covers_to date
  amount, credit, gst_rate (0), gst_amount (0), total   numeric(10,2), total >= 0
  issued_at, due_on, issued_by (null = the daily job)
  status             'unpaid' | 'paid' | 'void'
  void_reason, voided_by, voided_at
  UNIQUE (business_id) WHERE kind IN ('trial_end','renewal') AND status = 'unpaid'   -- one open renewal

subscription_payments            one per paid invoice; reversals are rows too
  id, invoice_id, paid_on date, method, journal_number, amount, note
  previous_paid_until date, previous_plan                 -- what a reversal restores
  recorded_by, recorded_at, reversed_at, reversed_by, reversal_reason

subscription_extensions          every Extend, with reason
  id, business_id, days, reason, previous_paid_until, by, at

invoice_counters                 (year PK, last_number), locked FOR UPDATE when numbering

billing_notices                  the email queue
  id, business_id, kind, for_paid_until, attempts, next_attempt_at, lease_until, sent_at, dropped_at
  UNIQUE (business_id, kind, for_paid_until)
```

- **Trigger** `AFTER INSERT ON business_information`: inserts the subscription as Premium monthly with
  `trial_ends_on = paid_until = billing_today + 2 months − 1 day`. (`app/api/info-setup/route.ts` is the only place a
  business is created, and it is not one transaction today, so a trigger is safer than app code.)
- **Backfill**: every existing business gets a row as **Premium, `paid_until = 2099-12-31`, no trial**, so the migration
  changes nothing for anyone. The live restaurants are moved later on purpose (section 13).
- Check constraints on every enum-like column; `covers_to >= covers_from`; `total = amount − credit + gst_amount`.
- `schema.sql` / the local schema docs are updated to match, as for every migration.

### 12.3 Prices and plan rules in code

- `lib/plans/prices.ts`: the price table. Copied onto every invoice, so a later price change never alters old invoices.
  Existing subscribers keep their price until their next renewal after a change (Proposed: and get 30 days' notice).
- `lib/plans/state.ts`: `billingToday()`, `subscriptionState(sub, today)`, `effectivePlan(sub, today)`. Pure functions.
- `lib/plans/prorate.ts`: the upgrade charge. Pure.
- `lib/plans/features.ts`: `PERMISSION_PLAN`.

### 12.4 `PERMISSION_PLAN`

`PERMISSION_PLAN: Record<BusinessPermission, "always" | "basic" | "premium">`. A full record over the business permissions,
so adding a permission without classifying it **fails the type check**. A unit test also checks that every Basic permission
is in the agreed list, so nothing slips into Basic by accident.

### 12.5 Where the plan is enforced

1. `getCurrentUserContext` reads the subscription with the business (one more query, once per request) and adds
   `effectivePlan` and `state` to the context.
2. `requirePermission` / `requirePermissionForRoute`: refuse with "Your plan does not include this" or "Your subscription
   has ended", and log the refusal like any other refusal (`noteAccessDenied`).
3. `assertEntitled`: re-reads the subscription `FOR SHARE` inside money transactions, so a downgrade and a payment cannot
   interleave.
4. `requirePagePermission` (today it always sends a refused person to `/owner-dashboard/order`): redirect to Billing
   (expired) or to Tables with a "Not in your plan" notice (Basic); `homeFor` / `landingPath` the same way (9.10).
5. Staff sign-in: refused (9.4).
6. Guests: one function for ordering, waiter call and "not available" (9.5).
7. The outbox worker (9.8).
8. Sidebar and settings read the same `PERMISSION_PLAN`, so a screen never offers what the server refuses.

### 12.6 New permissions

| Permission | Who | Notes |
|---|---|---|
| `billing:view` | owner; grantable to restaurant admin | the Billing page |
| `billing:manage` (exists, reserved) | owner; grantable to restaurant admin | choose plan, upgrade, cancel |
| `waiter-call:configure` | owner, restaurant admin | split from `settings:manage` |
| `platform:billing.view` | super admin, platform admin | super-admin Billing page |
| `platform:billing.manage` | super admin; grantable to platform admin | record, reverse, issue, void, extend, change plan |

Each new server action and route is added to `lib/auth/entry-points.ts` with its permission.

### 12.7 Audit events

`subscription.trial.start`, `subscription.invoice.issue`, `subscription.invoice.void`, `subscription.payment.record`,
`subscription.payment.reverse`, `subscription.plan.change`, `subscription.change.request`, `subscription.cancel`,
`subscription.extend`, `subscription.expire` (written by the daily job when it notices an expiry, as the system actor).
Each one is added to `lib/audit/events.ts` and `lib/audit/coverage.ts`.

### 12.8 The daily billing job

Added to `runDailyHousekeeping`, claimed once a day in SQL, run after 04:00 Bhutan time. Idempotent: running it twice
changes nothing.

1. Issue trial-end and renewal invoices due in the next 7 days (skip cancelled and suspended restaurants).
2. Queue the due-soon, ended and access-stopped emails (unique keys stop duplicates).
3. For restaurants that **became** expired since the last run: end staff sessions, drop guest caches, write
   `subscription.expire`.
4. Apply pending downgrades whose day has come (6.6), retrying blocked ones.
5. Log a one-line summary (counts only).

### 12.9 Kill switch

An env flag `SUBSCRIPTIONS_ENFORCED` (default **off**). Off: `effectivePlan` returns Premium for everyone and nothing is
refused, while the Billing pages, invoices and payments still work. This lets PRs 1 to 6 ship and be used safely, and gives
a one-line rollback if enforcement misbehaves on production. Turned on in PR 8.

### 12.10 Concurrency

- Recording a payment locks the subscription row (`FOR UPDATE`), so two super admins cannot record the same invoice twice
  (the invoice's `status = 'unpaid'` check inside the lock refuses the second).
- Invoice numbers come from `invoice_counters` under `FOR UPDATE`.
- The daily job runs under the housekeeping claim, so two servers never both issue invoices.

---

## 13. Moving the two live restaurants (Decided in principle; date open)

| Restaurant | Uses today | Moves to | Before moving |
|---|---|---|---|
| A | everything | **Premium** | nothing changes for them |
| B | menu only | **Basic** | check there are no staff accounts, open orders or open table visits; if staff accounts exist, tell the owner they will stop working |

Steps (PR 8):

1. Both stay Premium with `paid_until = 2099-12-31` from the migration, so nothing changes until we choose.
2. Tell both owners in person what is changing and when.
3. Set each one's plan and a free period until a date to be agreed (**open: 17.2**), recorded as **Extend** with reason
   "existing customer".
4. Turn on `SUBSCRIPTIONS_ENFORCED`.
5. Their first invoices are issued 7 days before that date, like any renewal.

Restaurants approved but not yet set up at launch get the trial when they finish setup (6.2). Pending signups go through
the new flow.

---

## 14. Security and abuse

- Owners can never set their own plan, `paid_until` or invoice status. (The owner's Upgrade / Switch / Cancel only issue
  an invoice or record a pending change; access is only ever **gained** when a super admin records a payment or extends.) Every write that does is `platform:billing.manage`.
- The owner's Billing page shows only their own business (the business comes from the signed-in user, never the request,
  as everywhere else). Invoice pages check the business on the server; an invoice id from another restaurant is "not found".
- Trial abuse by signing up again: handled at approval (6.1).
- A payment cannot be recorded twice (12.10). Reversals need a reason and are audited.
- The plan check fails closed: if the subscription cannot be read, the request is refused, except platform staff.

---

## 15. Testing plan

**Unit (Vitest)**

- `subscriptionState` and `effectivePlan` on every boundary: trial day 1, the day before and on each of `paid_until − 7`,
  `paid_until`, `paid_until + 1`, `paid_until + 7`, `paid_until + 8`; the 04:00 cut-over (03:59 and 04:00); month ends
  (31 Jan, 29 Feb); cancelled; enforcement off.
- `prorate`: same period, change of period, last day, first day.
- `PERMISSION_PLAN` is complete and Basic is exactly the agreed list.
- Invoice totals and number format.

**Database (`npm run test:db`)**

- The trigger creates a trial for a new business; the backfill gives existing ones Premium to 2099.
- Basic: cannot create an order, record a payment, open the dashboard, add staff, turn on phone ordering; can edit the
  menu, add a table, answer and configure waiter calls, receive calls through `/api/staff/attention`.
- Expired: everything refused except Billing and Profile; staff sign-in refused; guest endpoints refuse.
- Premium: unchanged (every existing DB test still passes with enforcement on).
- Record payment extends from the old `paid_until`; late within 30 days keeps the period; later starts today.
- Reverse payment restores `paid_until`; a reversal with a later payment is refused.
- Two concurrent record-payments: one wins.
- The daily job twice in a row issues each invoice and email once.
- Downgrade with an open order waits; after 3 nights it switches.
- Audit coverage passes with the new events.

**Manual, on local then on the TEST Cafe restaurant (`docs/test-restaurant.md`)**

A checklist in the PR for each state, signed in as owner, waiter, kitchen and as a guest on a phone: trial, choosing Basic,
due-soon banner, grace banner, expiry at 04:00 (moved by editing dates in the local database), paying again, upgrade with
the right charge, downgrade with an open table, cancel and undo, printing an invoice at A4, the Billing pages at 360px wide.

---

## 16. Pull requests, each safe to ship alone

| # | Change | Visible change |
|---|---|---|
| 0 | **Calls list on the Tables page**; `/api/staff/attention` and the stream accept `waiter-call:answer` | Owners see calls on Tables |
| 1 | Migration (tables, trigger, backfill), `lib/plans/*`, `PERMISSION_PLAN`, `waiter-call:configure` split, `upload-image` moved to permissions | None |
| 2 | Enforcement (12.5) behind `SUBSCRIPTIONS_ENFORCED` (off), with the database tests | None (flag off) |
| 3 | Super-admin Billing page, invoices, record and reverse payment, extend, void, change plan, printable invoice, audit events | Super admin can manage subscriptions |
| 4 | Owner Billing page, banner, expired screen, sidebar and settings by plan, Settings "Billing" group renamed "Checkout" | Owners see their plan |
| 5 | Trial choice card, upgrade (pro-rata), downgrade, period change, cancel, "no trial" on approval | Owners can change plans |
| 6 | Daily billing job and the email queue with templates | Invoices and reminders run themselves |
| 7 | Pilot on TEST Cafe with `SUBSCRIPTIONS_ENFORCED` on in the test setup | One test restaurant |
| 8 | Move the two live restaurants, turn enforcement on in production | Subscriptions are live |
| 9 | Plans and prices on the landing page (`app/(landing)/about/page.tsx` still says "One affordable monthly subscription") | Public wording |

Each PR lists what was and was not tested. Migrations are applied by file name on deploy, so PR 1's number may need renaming
if another PR takes it first. Rolling back the app does not roll back the migration, which is why it only adds.

---

## 17. Decisions and open questions

**Decided**

| Date | Decision |
|---|---|
| 2026-12-12 | Two plans, Basic and Premium; the feature split in section 3; no limits |
| 2026-12-12 | Prices in section 2 |
| 2026-12-12 | Waiter calls listed on the Tables page; also on Orders in Premium |
| 2026-12-13 | Basic owners land on the Tables page after sign-in, and are sent back there from pages their plan does not include |
| 2026-12-13 | No payment gateway: we invoice, they pay, a super admin records it |
| 2026-12-13 | 7 days of grace; banner and email from 7 days before expiry |
| 2026-12-13 | Expired: guests see "This menu is not available right now" |
| 2026-12-13 | Approve first and let restaurants use the system before paying |
| 2026-12-13 | Free trial: 2 months of Premium for every new restaurant |
| 2026-12-13 | Upgrades: charge the difference for the days left, upgrade at once |
| 2026-12-13 | Company not GST-registered: no GST on invoices; prices exclusive of GST |

**Open (need an answer before the PR named)**

1. **Our invoice details:** company name, address, TPN, bank account(s), signatory. *(Owner to supply; before PR 3.)*
2. **Free period for the two live restaurants:** until which date? *(Before PR 8.)*
3. **Refunds:** none by default (7.8)? *(Before PR 5.)*
4. **Data of expired restaurants:** keep indefinitely until asked (10)? *(Before PR 8.)*

**Proposed in this plan, for reviewers to confirm or challenge**

- The trial starts when setup is finished, not at approval (6.1).
- The billing day starts at 04:00 Bhutan time (5.2).
- Downgrades and period changes at the next renewal (6.6, 6.7).
- Pending downgrade waits up to 3 nights for open tables (6.6).
- Late payment: within 30 days of expiry the period continues; later a new period starts (6.9).
- No grace for a cancelled subscription (6.8).
- Suspension does not pause the clock (6.10).
- Full payments only in version 1 (7.6).
- Settings "Billing" group renamed "Checkout" (8.1).
- Push notifications are Premium, including for the owner (9.1).
- Kill switch `SUBSCRIPTIONS_ENFORCED`, off until PR 8 (12.9).
