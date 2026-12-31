# Plan: subscriptions, with two plans (Basic and Premium)

**Status: approved in review by Kezang (2026-12-22), Hemanth and Dechen (2026-12-23); their last notes applied 2026-12-23. Nothing is built.** Written from the code on `development` at `1f50da1` (after PR #247).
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

### Changes after the first review (Hemanth, 2026-12-13)

| Point | Where |
|---|---|
| The kill switch now gates every side effect (sessions, caches, downgrades, expiry event, outbox skip, guest rule, "ended" and "stopped" emails, grace and expired banners), with a database test | 12.8, 12.9, 15 |
| Upgrade defined for every state; never less than one day's charge; a free invoice can never unlock anything | 6.5, 12.2, 15 |
| One date for the renewal invoice, banner and email: `paid_until − 6` | 5.1, 6.1, 6.4, 7.4, 11, 12.8, 13 |
| Late payment after 30 days: "Reissue from today and record payment" in one transaction | 6.9 |
| Payments: a reversal is marked on the payment row; one live payment per invoice | 12.2 |
| `public.billing_today()` in SQL, tested against `billingToday()` | 5.2, 12.2, 15 |
| A 7-day wind-down to settle bills that were open at the switch to Basic | 6.6, 8.3, 9.7, 12.2, 15 |
| Invoice numbers have no gaps from failed transactions; voided invoices keep theirs | 7.1 |
| Screen sketches at 360px for every state, with the wording | 8.3a |

### Changes after the second review (Hemanth, approved 2026-12-14)

| Point | Where |
|---|---|
| States now meet exactly: Active is `today <= paid_until − 7`, Due soon starts at `paid_until − 6`; a test checks every day from −10 to +10 is in exactly one state; "first due-soon day" wording | 5.1, 5.3, 6.1, 6.4, 8.3, 11, 15 |
| Wind-down in two steps: `requirePermission` lets four permissions through, `assertEntitled` checks each order against `basic_since` and refuses new or paid orders; tested | 6.6, 12.5, 15 |
| A reissue after a long lapse uses the current price list; "Honour the old price" is an audited super-admin option | 6.9, 12.3, 15 |

### Changes after the third review (Kezang and Hemanth, 2026-12-14)

| Point | Where |
|---|---|
| **Blocking:** a renewal paid early no longer changes the plan; `pending_from` (old `paid_until` + 1) says when the new plan starts, `effectivePlan` reads it, the daily job promotes it; test: Premium to 14 Mar, Basic paid 9 Mar, Premium on 14 Mar, Basic on 15 Mar | 6.3, 6.4, 6.6, 6.7, 12.2, 12.8, 15 |
| **Blocking:** with the flag off, new real restaurants get the 2099 row (no trial, invoice, banner or email) until the go-live date; trials start at go-live; test added | 6.1, 12.2, 12.9, 13, 15, 16 |
| A cancelled restaurant coming back: the owner's "Choose a plan and reopen" or the super admin's "Issue invoice" creates the invoice | 6.8, 6.9, 15 |
| The 3-night wait for open tables is removed; the switch happens on the day and the 7-day wind-down settles open bills | 6.6, 9.6, 12.2, 12.8, 15, 17 |
| One wording for dates: "Your plan ended on 14 Mar" and "Access stopped on 22 Mar" | 8.3a, 8.4 |
| Kitchen and bar screens have no sidebar (#249); nothing to change there in PR 4 | 9.4 |

### Changes after the fourth review (Hemanth, 2026-12-14)

| Point | Where |
|---|---|
| A renewal that is paid but not started yet **locks** the pending change: undo is refused; an upgrade invoices the price difference on the renewal period and keeps Premium across `pending_from`; test added | 6.3, 6.5, 6.6, 15 |
| Every plan check reads `effectivePlan`, never `subscriptions.plan`; a test enforces it | 12.2, 15 |
| A trial-end invoice paid early also uses `pending_from = trial_ends_on + 1` | 6.1, 6.3, 15 |

### Changes after the fifth review (Dechen, with Kezang, 2026-12-15)

| Point | Where |
|---|---|
| **Blocking:** an invoice must still describe the subscription when paid: `priced_paid_until` on every invoice; an upgrade payment is refused if `paid_until` moved or its period is over ("Void and reissue from today"); an upgrade payment re-prices the open renewal; a renewal payment sets `pending_*` from the invoice; tests for the three orders | 6.5, 12.2, 15 |
| A notice row can no longer roll back a payment: keyed by invoice or payment id, `ON CONFLICT DO NOTHING` | 11, 12.2, 15 |
| Reversals that lower access end sessions in their own transaction, a reversal to Basic starts the wind-down, and the stream re-checks `effectivePlan` | 7.6, 9.4, 15 |
| `expiry_handled_for` marks the expiry the job has handled | 12.2, 12.8, 15 |
| One anchor for the 30-day rule: the first expired day | 5.3, 6.8, 6.9, 7.5, 15 |

### Changes after the sixth review (Dechen, 2026-12-15)

| Point | Where |
|---|---|
| **Blocking:** Extend voids the open renewal, trial-end and upgrade invoices it makes stale, and the job reissues the renewal; test added | 6.5, 6.11, 15 |
| **Blocking:** the `covers_from = paid_until + 1` check applies only to invoices that continue the old period (`continues_period`); the 6.9 reissue and a reopen after 30 days start a new period and set `paid_until` themselves; tests added | 6.5, 6.8, 6.9, 12.2, 15 |
| Answer: when the owner has already paid, the refusal screen takes the amount received; equal, higher (difference or "Honour the old price") and lower (record the new total, refund the overpayment outside the system) | 6.5, 15 |

### Notes after the approvals (Hemanth and Kezang, 2026-12-15 and 16)

| Point | Where |
|---|---|
| A difference invoice for a renewal that has not started is refused once `pending_from` has come | 6.5 check 1, 15 |
| `billing_notices` period key is partial; invoice and payment notices leave `for_paid_until` null | 12.2, 15 |
| Extend lists the invoices it voids and takes the amount already received for each | 6.5, 15 |
| The Grace and Expired Premium invoice is a `renewal`; a `trial_end` invoice gets the same checks | 6.5, 15 |
| A super admin's plan or period choice is refused while a paid renewal has a locked pending change | 6.5, 6.6, 6.11, 15 |
| A reversal is refused if a later Extend (or, for an upgrade, a paid re-priced renewal) depends on it; **Reverse Extend** added; reversing an upgrade payment voids the Premium renewal it issued and reissues the restored one | 7.6, 12.2, 12.7, 15 |
| Check 2 clears only `pending_plan`; a chosen period change is kept | 6.5, 15 |

### Changes after the seventh review (all three, 2026-12-21 and 22)

| Point | Where |
|---|---|
| **Blocking:** each pending column counts on its own in `effectivePlan` and the job; `pending_from` is set only while a pending value exists, enforced by a database check; tests added | 6.5, 12.2, 12.8, 15 |
| Reverse Extend voids the invoices it makes stale | 7.6, 15 |
| Extend asks for money already received only on renewal and trial-end invoices | 6.5 |
| Reversing an upgrade voids the current open renewal, not only the recorded one | 7.6, 15 |
| Day-boundary test for check 1 | 15 |
| A paid period change stays locked after the upgrade difference is paid; check 2 wording | 6.5, 6.6 |

### Notes after the final approvals (all three, 2026-12-22 and 23)

| Point | Where |
|---|---|
| The `pending_from` database check is in the table definition, not only in the text | 12.2 |
| A renewal payment sets each pending column only where the invoice really differs, so a period that is not changing is never locked | 6.5 check 3, 6.6, 15 |
| Reversing a difference payment puts back the pending switch to Basic, also when its day has already come | 7.6, 15 |
| The locked-change test matches the rule: only `pending_plan` is cleared, a paid period change stays | 15 |
| What happens to `pending_from` is written once, in the locked-renewal row; refund references point to 7.8 | 6.5 |

### Notes from building PR 3 (2026-12-25)

What the code does where this plan was silent or turned out to need a change:

| Point | Where |
|---|---|
| A restaurant whose period starts on the 29th, 30th or 31st goes back to that day after a short month, instead of staying on the 28th | 5.2, 12.2 |
| A Basic renewal paid after its period began applies at once, and the wind-down counts from the payment, not from the first day of the period | 6.3, 12.2 |
| "Honour the old price" is offered only when the old price is lower and it is the same kind of invoice; the amount already received starts at the old invoice's total | 6.9 |
| A change of plan whose day has come is copied to `plan` by the next payment as well as by the daily job, also while enforcement is off | 12.2 |
| A refusal by the plan is not logged as "access denied": nobody tried anything they may not do | 12.5 |
| The invoice shows no owner name: the app does not store one | 7.2 |
| Guest pages already open or cached can show the old plan for up to 15 minutes after enforcement is turned on | 13 |

### Notes from building PR 5 (2026-12-28): the simple version

The product owner asked to keep this simple (2026-12-27). An owner can do **two things** on Billing, and nothing else:

1. **Upgrade to Premium**, any time. They pay the price difference for the days left. Premium starts when the payment is recorded.
   The end date and monthly or yearly stay as they are.
2. **Choose the plan of the next renewal**: Basic or Premium, monthly or yearly. It starts when the paid days are over.

Example: Basic monthly with 15 of 30 days left. The upgrade costs (1,480 − 480) × 15 ÷ 30 = Nu. 500, and the next renewal is
Nu. 1,480.

| Point | Where |
|---|---|
| No **Cancel subscription**: an owner who wants to stop does not pay, and the 7 days of grace apply as for everyone. `cancelled_at` stays in the table and the rules understand it, but nothing sets it | 6.8 |
| No refunds: what is paid is paid | 7.8 |
| An owner cannot change between monthly and yearly in the middle of a period. The super admin still can, together with an upgrade | 6.5 step 4, 6.7 |
| An owner has at most one upgrade invoice to pay: pressing Upgrade again is refused while it can still be paid | 6.5 |
| An owner does not cancel an upgrade invoice, they leave it unpaid. If it had turned the open renewal into one for Premium, choosing Basic for the next renewal brings the Basic one back | 6.5 steps 5 and 6 |
| An owner who has already paid a Basic renewal and wants to keep Premium sees **Stay on Premium** (the difference for that period) | 6.5, 6.6 |
| The "no trial" checkbox on approval is not built. It has no use before trials start, so it moves to PR 8 | 6.1 |

### Notes from building PR 6 (2026-12-29)

| Point | Where |
|---|---|
| **The job issues no invoice while our TPN, bank account or signatory is missing** (`lib/plans/company.ts`). The renewal is counted as held, no reminder is queued for it, and the next run after they are filled in issues it. The super admin can still issue one by hand | 12.8 step 1 |
| **A second switch, `BILLING_EMAILS_ENABLED` (off)**, for the e-mails only: they are queued, not sent, until the new sender address works. They are not sent either while our own details are missing. Queued ones are dropped after 3 days, on or off, so switching it on sends no old news | 11 |
| Each e-mail is written when it is sent, from what is true then. One that is no longer true (paid since, cancelled since, restaurant suspended) is dropped | 11 |
| The renewal invoice and its reminder are one e-mail, not two | 11 |
| "Trial started" is not built yet: no trial starts before go-live, so it comes with PR 8. There is no "moving to Basic" e-mail: "payment received" says from when Basic starts | 11, 12.9 |
| The job runs in the first minute after 04:00 in Bhutan. If one restaurant fails, the others go on and the job tries again every hour until it is done | 12.8 |
| A restaurant closed for more than 30 days gets no invoice from the job: the period would have to start on the day it is paid (6.9) | 12.8 step 1 |
| Nothing has to end the 7 days in which open bills can be settled: that is worked out from the date | 12.8 step 4 |

### Notes from building PR 7 (2026-12-31)

| Point | Where |
|---|---|
| The trial run is a checklist, `docs/subscription-pilot.md`, and a script that puts a TEST restaurant into any state, `db/ops/set-test-subscription.sql`. The app itself did not change | 15, 16 |
| There is no separate test server, so the trial run on the live server switches `SUBSCRIPTIONS_ENFORCED` on for everyone for a short time. That is safe before go-live, because every other restaurant is on Premium without an end date; the script says so, or names the ones that are not, before the switch is touched | 12.9 |
| The super admin pages still cannot set an end date in the past, on purpose | 6.11 |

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
list on the **Tables page** (a **Waiter calls** panel, `WaiterCallsPanel`, with the same cards as Requests on Orders). In Premium the list also stays on the Orders page, because waiters,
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
| **Trial** | before the first paid period, up to and including `paid_until − 7` (`paid_until` is the trial's last day) | Premium | Billing: "Free trial of Premium until 14 Feb", plan choice card | normal | normal |
| **Active** | `today <= paid_until − 7` (7 or more days away) | the plan | nothing special | normal | normal |
| **Due soon** | `paid_until − 6 <= today <= paid_until` (the first due-soon day through the last paid day; for a trial, from `trial_ends_on − 6`) | the plan | amber banner on every page, email | normal | normal |
| **Grace** | `paid_until + 1 <= today <= paid_until + 7` | the plan | red banner with days left, email | normal | normal |
| **Expired** | `today >= paid_until + 8` | none | only Billing and Profile; a full-page "Your subscription has ended" | sign-in refused | "This menu is not available right now" |

Every day falls in exactly one row (a test checks each day from `paid_until − 10` to `paid_until + 10`): the rows meet at
`paid_until − 7 | −6`, `paid_until | +1` and `paid_until + 7 | +8`. The Trial and Active rows are the same state with the
same dates; Trial is shown instead of Active only while the restaurant has never paid.

**Decided:** 7 days of grace; banner and email 7 days before expiry; guests see "not available" once expired.

**One date rule for the reminder (clarified after review).** "7 days before" means the 7 billing days `paid_until − 6`
to `paid_until`. The renewal invoice, the banner and the "renews in 7 days" email all start on `paid_until − 6`
(sections 5.3, 6.4, 11 and 12.8 use this same day).

### 5.2 Time and dates

- **Bhutan time.** Every date is an Asia/Thimphu date. The server runs in UTC, where midnight is 06:00 in Bhutan; using
  UTC dates would flip states mid-morning. "Today" has exactly two sources that must always agree: `billingToday()` in
  TypeScript, and a SQL function `public.billing_today(at timestamptz DEFAULT now())` used by the trigger and the daily job's
  queries (added after review). (Check constraints cannot use it, since it reads the clock; none need to.) Both apply the same rule: the Asia/Thimphu
  date of `at − 4 hours`. A database test runs both at 03:59 and 04:00 Bhutan time, at a month end and at a year end,
  and fails if they differ.
- **The billing day starts at 04:00, not midnight. (Proposed.)** A restaurant serving dinner past midnight is never cut off
  mid-service when its grace ends; access stops at 4 am, when nearly every restaurant is closed. (The Close day feature
  already shows that some restaurants trade past midnight.)
- **Months.** A monthly period from 15 Jan covers 15 Jan to 14 Feb. Postgres month arithmetic clamps to the month end:
  a period starting 31 Jan ends 27 Feb (31 Jan + 1 month = 28 Feb, minus 1 day), and the next starts 28 Feb. The one after
  that starts on 31 Mar again (changed in PR 3): the subscription remembers a start day of 29, 30 or 31 in `renewal_day`, so a
  restaurant does not lose up to three days of its month for good because of one February.
- **Years.** A yearly period from 29 Feb 2028 ends 27 Feb 2029, by the same rule.
- **Trial.** 2 months from the day it starts, by the same month rule.

### 5.3 A timeline example (monthly Premium)

| Billing day | What happens |
|---|---|
| 7 Mar | Last Active day (`paid_until − 7`) |
| 8 Mar | First due-soon day (`paid_until − 6`): invoice for 15 Mar to 14 Apr issued; amber banner starts; "renews in 7 days" email |
| 14 Mar | `paid_until`; last day of the paid period |
| 15 Mar | Grace day 1; red banner "7 days left"; "your plan has ended" email |
| 21 Mar | Grace day 7; last day with access |
| 22 Mar, 04:00 | Expired; owner sees Billing only; staff signed out; guests see "not available"; "access stopped" email |
| 25 Mar | Payment recorded. Within 30 days of the first expired day (22 Mar), so the period still runs 15 Mar to 14 Apr (section 7.5). Everything returns at once. |

**The anchor of the 30-day rule (clarified after review).** One day is used everywhere (5.3, 6.8, 6.9, 7.5 and the tests):
the **first expired day**, which is `paid_until + 8` (22 Mar here), or `paid_until + 1` for a cancelled subscription, which has no grace
(6.8). A payment recorded **up to 30 days after it** (on or before first expired day + 30) continues the old period; a
later one starts a new period on the payment day. Grace days are not counted against the owner.

---

## 6. Flows

### 6.1 A new restaurant (Decided: approve first, 2-month Premium trial)

1. **Sign up.** Unchanged. The owner does not choose a plan. The landing page shows the plans and prices.
2. **Approval.** The super admin approves on Pending registrations, as today. The approval email now also says
   "You get 2 months of Premium free from the day you finish setting up."
3. **First sign-in and setup.** The owner completes `/information-setup` as today. **Creating the business starts the trial**
   (Proposed: from setup, not from approval, so an owner who sets up two weeks after approval still gets two full months).
   A database trigger creates the subscription in the same insert (section 12.2), so no business can ever exist without one.
   **Before go-live (changed after review):** until the go-live date is set in PR 8, the trigger gives a new business the
   same row as the two live restaurants (Premium, `paid_until = 2099-12-31`, no trial), so no real restaurant gets an
   invoice, banner or email while enforcement is off. Trials start from the go-live date (13). Everything in this
   section describes the system after go-live.
4. **Using everything.** Premium for 2 months. The Billing page shows "Free trial of Premium until 14 Feb" and a card
   **Choose your plan for after the trial** (Basic or Premium, monthly or yearly, with prices and what each includes).
5. **On the first due-soon day of the trial** (`trial_ends_on − 6`): the daily job issues invoice 1 for the chosen plan, starts the amber banner and queues
   the email. **If the owner has not chosen, invoice 1 is Premium monthly** (what they have been using), and the banner
   says they can still change it. Choosing a different plan while invoice 1 is unpaid voids it and issues the right one.
6. **Choosing Basic** shows exactly what will go away (staff accounts, orders, payments, reports, activity log) and asks
   to confirm. Basic starts the day after the trial ends, even if the owner pays early (6.3; section 6.6 for what happens to staff and open orders).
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
3. In one transaction: the invoice becomes **Paid**, the subscription's `paid_until` is extended, an audit event is
   written, a "payment received" email is queued, and the restaurant's caches are dropped (section 12.8).
   **Paying a renewal never changes the current plan or period (changed after review).** If the renewal is for a different
   plan or period (a pending downgrade or period change), `plan` and `period` stay as they are, `pending_plan` and
   `pending_period` stay set, and the payment stores `pending_from = old paid_until + 1`, the first day of the paid
   renewal period. The new plan applies from that day, never earlier (12.2, 12.5). Only a payment that **upgrades**
   (6.5) changes `plan` at once, because the owner is paying for Premium from today. Setting `pending_from` **locks**
   the pending change (6.6).
   **The same rule covers the trial (added after review).** A trial-end invoice paid during the trial stores
   `pending_from = trial_ends_on + 1`, so an owner who chooses Basic and pays on day 50 keeps Premium to the last trial
   day and is Basic from the next one. For an invoice with no change of plan or period (same plan renewed), nothing
   is pending and `pending_from` stays empty.
4. The owner's Billing page shows **Paid** at once and the banner disappears.

**Example.** Premium paid to 14 Mar. The Basic renewal is issued on 8 Mar and paid on 9 Mar. `paid_until` becomes 14 Apr,
`plan` stays Premium, `pending_plan = basic`, `pending_from = 15 Mar`. The restaurant is Premium through 14 Mar, with its
staff and orders, and Basic from 15 Mar. A Basic renewal paid late, in Grace (say on 18 Mar), already has `pending_from` in
the past (15 Mar), so Basic applies as soon as the payment is recorded: the payment itself changes `plan`, with `basic_since` =
the moment it was recorded, so bills opened during Grace can still be settled for the full 7 days (9.4).

### 6.4 Renewal

- On the **first due-soon day**, `paid_until − 6` (8 Mar for a `paid_until` of 14 Mar, the same day the banner starts;
  5.1 and 5.3), the daily job issues the renewal invoice for the next period, using the pending plan or period if the
  owner chose one, otherwise the current ones. **At most one open renewal invoice** per restaurant.
- Recording its payment extends `paid_until` by one period **from the old `paid_until`**, so paying a few days late
  gives no free days and paying early loses none. A change of plan or period in that invoice starts on the first day of
  the new period, not on the payment day (6.3).

### 6.5 Upgrade: Basic to Premium (Decided: charge the difference, upgrade at once)

1. The owner presses **Upgrade to Premium** on Billing (or the super admin does it for them).
2. An **upgrade invoice** is issued at once for the days left in the current period:
   `charge = round((premium_price − basic_price) × days_left ÷ days_in_period)` for the same period type
   (monthly or yearly), rounded to the ngultrum, where `days_left` counts today.
   Example: yearly Basic, 9 months left of 12: about Nu. 11,220 − Nu. 3,670 = **about Nu. 7,550**.
3. Premium unlocks the moment that invoice's payment is recorded. `paid_until` does not move.
4. If the period changes too (Basic monthly to Premium yearly; only the super admin can do this, see the notes on PR 5), the
   upgrade is done as a **new period starting today**: invoice = full new price − credit for the unused Basic days. `paid_until` becomes the new period's end.
5. If a renewal invoice is already open (from the first due-soon day), it is voided and reissued for Premium, and the upgrade charge
   covers only the days left before it.
6. An unpaid upgrade invoice changes nothing and never blocks renewal. The owner simply leaves it unpaid; the super admin can
   void it.

**An invoice must still describe the subscription when it is paid (added after review).** The plan must not trust the
subscription's columns more than the invoices: an invoice is the record of what was sold. Every invoice stores
`priced_paid_until`, the subscription's `paid_until` at the moment it was priced (12.2). Three checks inside the
record-payment transaction, which already holds the subscription row lock (12.10):

1. **An upgrade payment is refused** if `subscriptions.paid_until` is no longer the invoice's `priced_paid_until`
   (a renewal was paid since), or if `billing_today()` is past it (the period the invoice priced is over), **or, for a
   difference invoice priced for a renewal that has not started yet (the locked-renewal row below: its `covers_from` is
   `pending_from`, later than its issue day), if `billing_today() >= covers_from`**. Once that day has come the switch to
   Basic has happened and the invoice would charge for Basic days already lived, so it is refused and reissued pro-rata
   as the "Active on Basic" row. The screen
   says "This upgrade was priced for a period that has changed" and offers **Void and reissue from today**, in one
   transaction like the 6.9 reissue: the old invoice is voided and a new one is priced against the subscription as it is now
   (the locked-renewal row of the table below, the Active row, or the Grace and Expired row). The refused payment
   changes nothing.
2. **An upgrade payment re-prices the open renewal.** In the same transaction as the payment, an open renewal invoice for
   the restaurant is voided and reissued for Premium (step 5, now also run at **payment** time, not only at issue time).
   **Only `pending_plan` is cleared** (added after review): a period change the owner also chose (`pending_period`) is kept,
   and the reissued renewal is for Premium **in the pending period**, so an owner who chose yearly is not silently put back
   on monthly. When the renewal has already been paid, the locked-renewal row of the table below says what happens to
   `pending_from`. The payment row records the two invoices involved
   (`voided_invoice_id`, `reissued_invoice_id`, 12.2) so a reversal can undo them (7.6).
3. **A renewal or trial-end payment takes the plan and period from the invoice.** (A `trial_end` invoice continues the
   trial period the same way, with `covers_from = trial_ends_on + 1 = paid_until + 1` and `continues_period = true`, so
   everything below applies to it too.) If the invoice's `plan` or `period` differs from the subscription's, the pending
   change is set from **the invoice**, with `pending_from = old paid_until + 1` (6.3), never from what the owner chose
   earlier. **Each column is set only where it differs** (added after review): a Basic monthly invoice on a Premium
   monthly subscription sets `pending_plan = basic` and leaves `pending_period` null, so a period that is not changing is
   never locked (6.6). The comparison is with the stored `plan` and `period`, after the transaction has first promoted
   any earlier pending change whose `pending_from` has come and which the daily job has not promoted yet (the same step as
   12.8 step 4, and like it only when `isEnforced()`); the `previous_*` values are saved after that. Without this, leaving
   a column null could bring back a plan or period that had already ended. A renewal payment **that continues
   the old period** is also refused if the invoice's `covers_from` is not `subscriptions.paid_until + 1` (another renewal
   was paid first). **This refusal does not apply to an invoice that starts a new period** (added after review): the
   reissue after more than 30 days (6.9) and **Choose a plan and reopen** after more than 30 days (6.8) set `covers_from`
   to the payment day and set `paid_until` to the new period's end in the same transaction, so there is no stale
   `paid_until + 1` to compare with. The invoice records which kind it is (`continues_period boolean`, 12.2), and the
   check reads that flag.

**Extend voids the invoices it makes stale (added after review).** **Extend** (6.11) moves `paid_until`, so every open
renewal, trial-end and upgrade invoice was priced against a `paid_until` that no longer exists and could never pass the
checks above. In its own transaction, Extend therefore **voids every open invoice of those kinds** (reason "The
end date was changed"), writes the `subscription.invoice.void` events, and leaves the renewal to the daily job, which
issues it once on the restaurant's first due-soon day (12.8 step 1; the one-open-renewal rule no longer blocks it). If
the restaurant is already inside its due-soon window, the job issues it on its next run. An upgrade the owner had open
is not reissued: Billing shows "Your period changed. Press Upgrade again" and prices it fresh. Extend never moves
`pending_from`. Extend is used for the two live restaurants' free period (13) and to give days back after a mistaken
suspension (6.10), so this must be tested (15).

**Extend lists what it will void and asks about money received (added after review).** Before it is confirmed, the Extend
screen lists every open invoice it will void (number, kind, total). Next to each **renewal or trial-end** invoice is the
same **Amount already received** field as below. An upgrade invoice has no such field, because Extend never reissues an
upgrade; money already sent for one is refunded outside the system (7.8). If the super admin enters an amount for an
invoice, Extend reissues that invoice at once for the extended period (instead of leaving it to the job) and records the amount against it under the three cases below, in the same
transaction; with nothing entered, the invoices are only voided.

**When the owner has already paid (added after review).** "Void and reissue from today" (check 1), the 6.9 reissue and the
Extend voids assume nothing has been paid yet. Often the transfer has already been made by the time the super admin
sees the refusal. The refusal screen shows **Amount already received** (a field the super admin fills in from the bank
record) and then:

- **The new total equals the amount received:** record it against the reissued invoice. One transaction.
- **The new total is higher:** the owner pays the difference; the invoice stays unpaid until then (full payments only, 7.6).
  Or the super admin chooses **Honour the old price** (6.9), which reissues at the amounts the owner actually paid and
  writes the reason to the audit event.
- **The new total is lower:** record the lower new total against the reissued invoice. The overpayment is **written in the
  payment's note and refunded outside the system** (7.8; no credit balance in version 1, 7.6).

The three orders this closes: (A) upgrade issued, renewal issued, upgrade paid, renewal paid: step 2 voids and reissues
the Basic renewal as Premium when the upgrade is paid, so the renewal paid on 12 Mar is the Premium price. (B) renewal
paid, then the old upgrade: refused by check 1; the reissued upgrade is priced for the renewal period (6.5 table).
(C) upgrade paid after `paid_until`: refused by check 1; Grace and Expired use a normal Premium invoice (table).

**What kind is the invoice in Grace and Expired? (added after review)** The "normal Premium invoice for one full period"
of the table is a **`renewal`**, never an `upgrade` (check 1 would refuse an upgrade there, since its period is already
over). Within 30 days of the first expired day it continues the old period (`continues_period = true`, `covers_from =
paid_until + 1`, so check 3 applies); after that it is the 6.9 reissue (`continues_period = false`). When it is paid,
check 3 sets `pending_plan = premium` from the invoice with `pending_from` already in the past (or the payment day), so
Premium applies at once.

**A super admin choosing a plan or period is refused too (added after review).** While a paid renewal has a locked
pending change (6.6), the super admin's "choose the plan or period for the owner" (6.11) is refused exactly like the
owner's undo or choice, with the same message. Only an upgrade can change it.

**Upgrade in every state (added after review).** The pro-rata formula applies **only** when there are paid days left.

| State when the owner upgrades | What happens |
|---|---|
| Trial | Nothing to upgrade: the trial is already Premium. The owner's choice of plan for after the trial is just set to Premium. |
| Active | Pro-rata, as steps 2 to 4. |
| Due soon, renewal invoice open | Step 5: the renewal invoice is voided and reissued for Premium; pro-rata for the days left before it. |
| Renewal already paid early | `paid_until` has already moved to the end of the next period, so this is Active: pro-rata across **all** paid days left (the formula is linear, so `days_left` may be more than one period). |
| Grace or Expired | **No pro-rata.** The open Basic invoice is voided and a normal Premium invoice for one full period is issued, under the late-payment rule (6.9: continuing from the old `paid_until` within 30 days of the first expired day, otherwise from the payment day). |
| Cancelled (still before `paid_until`) | The upgrade **removes the cancellation** (the owner confirms it), then it is Active or Due soon above. |
| Pending downgrade to Basic, **renewal not yet paid** (`pending_from` empty) | The upgrade **clears the pending downgrade**. Since the plan is still Premium until the renewal, nothing is charged. |
| Pending downgrade to Basic, **renewal already paid** (`pending_from` set, Premium still running; added after review) | The pending change is **locked** (6.6): the owner has paid the Basic price for the renewal period. Clearing it would give Premium for that whole period at the Basic price. The upgrade issues an `upgrade` invoice for **the price difference on the paid renewal period** (`premium_price − basic_price` for the period, covering `pending_from` to `paid_until`; the formula gives the full difference because the whole period is still to come). Paying it clears `pending_plan`; a paid period change (`pending_period`) stays pending and locked until `pending_from`, then applies, and if there is none `pending_from` is cleared too (12.2); `plan` is already Premium, so Premium continues across `pending_from`. The invoice is refused once `pending_from` has come (check 1). Unpaid, it changes nothing and the Basic switch still happens. If `pending_from` has already passed, the restaurant is on Basic and this is the "Active" row. |
| In a downgrade wind-down (6.6) | As Active on Basic: pro-rata for the days left. Paying it ends the wind-down. |

**Two hard rules,** enforced in `lib/plans/prorate.ts` and by a database check:

- An upgrade charge is **never less than the price of one day** of the difference (`days_left >= 1`; on the last paid day
  it charges that one day). The formula is never used with `days_left <= 0`; those states use the table above.
- An invoice with `total <= 0` **can never unlock anything.** Recording a payment refuses it, and the invoice table's check
  is `total > 0` for every kind except `correction` (which can be 0 only to record a free change, and never extends access).

### 6.6 Downgrade: Premium to Basic (Proposed: at the next renewal)

- The owner chooses Basic on Billing; it becomes the **pending change**, shown as "Basic from 15 Apr". No refund for the
  rest of the Premium period. It can be undone until that day, **but only while the Basic renewal is unpaid**. The lock
  covers a paid **period** change too: after the upgrade difference is paid, a pending period from the paid renewal stays
  locked until `pending_from`, because that period has been paid for. If the paid renewal did not change the period,
  nothing is pending after the difference is paid and nothing is locked (6.5 check 3).
  **Once the renewal invoice is paid, the pending change is locked (added after review).** Undoing it would give Premium
  for the whole renewal period at the Basic price, so undo (and choosing another plan or period) is refused with "You
  have already paid for Basic from 15 Apr. To stay on Premium, upgrade; the difference for that period is invoiced."
  The upgrade is the only way out (6.5). The same refusal applies when the **super admin** chooses a plan or period for
  the owner (6.11). If the super admin reverses the payment (7.6), the change is unlocked again.
- The renewal invoice is for Basic.
- **On the first Basic day** (`pending_from`: the day after the Premium period the owner paid for ends, 6.3; or the day after the trial ends
  with Basic chosen). Paying the Basic invoice early does **not** bring this day forward:
  - Staff accounts are **kept but cannot sign in**; their sessions are ended at once (as suspending does today).
    Re-upgrading brings the same accounts back with the same usernames and passwords.
  - Guest ordering stops. Its setting is kept, so it returns as it was after an upgrade.
  - Push subscriptions of staff devices stay stored but no notifications are sent (section 9.8).
  - Orders, payments, transactions, the activity log and reports are **kept** and come back after an upgrade.
- **The switch happens on the day, with no waiting (changed after review).** An earlier draft waited up to 3 nights for
  open tables to close. That overlapped the wind-down below and needed an extra state, banner and retry, so it is removed:
  the switch happens at 04:00 on `pending_from` whatever is open, and the wind-down settles what was open.
- **Wind-down for bills still open at the switch (added after review).** Payments are Premium, so without this an owner
  who switched with open bills could not record the money they take for them. For **7 days after the switch**:
  - The owner's Billing page and Tables page show a **Settle open bills** list: every unpaid order and open table visit
    that existed at the moment of the switch, with its table and amount.
  - On those orders only, the owner can still: record a payment, write off the bill, close the table, and print its
    receipt (`payment:record`, `payment:combine`, `session:write-off`, `receipt:view`). The permission check lets these four
    through during the wind-down, and the money transaction then checks the order itself: it must have been created before
    `subscriptions.basic_since` and still be unpaid (12.5 step 3). Anything else is refused. No new order can be created;
    staff still cannot sign in, so the owner settles them.
  - After 7 days, or once the list is empty, the wind-down ends. Anything still open stays in the database, unpaid,
    and is visible again after an upgrade.
- **Expiry has no wind-down.** Access stops entirely after grace (14 days of warnings). Open bills stay in the database
  and are reachable again as soon as the restaurant pays.

### 6.7 Changing the period (monthly ↔ yearly)

At the next renewal, as a pending change (`pending_period`, applied from `pending_from`, like a downgrade in 6.3). The renewal invoice is for the new period. (Combined with an upgrade, see 6.5 step 4.)

### 6.8 Cancelling (Decided 2026-12-27: not built)

There is no cancel button. An owner who wants to stop does not pay the renewal: grace, then expired, like any renewal. The rest of
this section is kept as the design in case it is wanted later.

- The owner presses **Cancel subscription** on Billing and confirms. Nothing changes until `paid_until`: no renewal invoice
  is issued and no reminder emails are sent, only one "your subscription ends on …" note.
- After `paid_until` there is **no grace** for a cancelled subscription; it goes straight to Expired.
- The owner can undo the cancellation any time before `paid_until`. Undoing it puts the restaurant back in the normal
  cycle: if it is already in the due-soon window the daily job issues the renewal invoice on its next run; otherwise
  on the first due-soon day as usual.
- **Coming back after the cancellation took effect (added after review).** A cancelled subscription gets no renewal
  invoice (12.8 step 1 skips it), so there is nothing to pay at first. **Who issues the invoice:** the owner, with
  **Choose a plan and reopen** on Billing (plan and period, then the invoice is issued at once, kind `renewal`); or the
  super admin, with **Issue invoice** on the restaurant's Billing page. The 30-day rule of 6.9 then decides the period:
  within 30 days of the first expired day (`paid_until + 1` for a cancelled subscription, 5.3) the period continues from the old `paid_until`; later it starts on the payment day
  (by **Reissue from today and record payment**, as in 6.9). A reopen invoice that starts a new period has
  `continues_period = false`, `covers_from` = the payment day, and sets `paid_until` to the new period's end in the same
  transaction (6.5, check 3). One that continues the old period has `continues_period = true`.
- **No refunds** for the unused part of a period (7.8).

### 6.9 Coming back after expiry

- Data is kept (section 10). The Billing page shows the last unpaid invoice and "Pay to reopen". (A **cancelled** restaurant
  has no unpaid invoice; it starts with **Choose a plan and reopen**, 6.8.)
- **Within 30 days of the first expired day (Proposed; the anchor is defined in 5.3):** paying the existing invoice restores access; the period is the invoice's
  period, so the restaurant pays for the days it was locked out. This stops "let it lapse each month and pay late".
- **More than 30 days after the first expired day:** a period **starting on the payment day**, so a restaurant returning after months
  does not pay for months it could not use. **How (clarified after review):** when the super admin opens **Record payment**
  for a restaurant that has been expired for more than 30 days, the screen says "This restaurant has been closed since
  22 Mar. The paid period will start today." and offers only **Reissue from today and record payment**. In **one transaction** it voids the stale invoice (reason
  "reissued on late payment"), issues a new one for the same plan and period covering today onwards, records the payment
  against the new one and sets `paid_until` to the new period's end. The new invoice has `continues_period = false`, so
  the `covers_from = paid_until + 1` check of 6.5 does not apply to it. The owner sees the voided and the new invoice on their Billing page.
  **Which price (clarified after review): the current price list, not the stale invoice's.** A period starting today is a
  new period, so it is priced like any new renewal (12.3: a price change applies from the next period a restaurant
  starts). The screen shows both numbers before the super admin confirms ("The old invoice was Nu. 1,480.00; today's
  price for this plan is Nu. 1,580.00"), and the amount received starts at the old invoice's total, which is what the owner was
  asked for. If the owner already paid the
  old amount, the super admin records it as a payment of the old total only when the two totals are equal; otherwise
  they either reissue and ask the owner for the difference, or choose **Honour the old price** (a super-admin option that
  reissues at the old invoice's amounts and writes the reason to the audit event; offered only when the old price is the lower
  one and both invoices are of the same kind, so an upgrade's price can never pay for a whole new period). Until prices actually change, the two
  totals are always equal and none of this appears. (The general rule for money already received is in 6.5, "When the
  owner has already paid".)
- Either way, the same QR codes work again within seconds of the payment being recorded.

### 6.10 Suspension and subscriptions

Suspension already exists (Restaurants page → Suspend: the owner's status becomes `rejected` and they are signed out). It is
a platform decision, separate from billing:

- Suspension **does not pause** the subscription clock (Proposed). If we suspend a restaurant by mistake, the super admin
  uses **Extend** to give the days back.
- A suspended restaurant gets no billing emails or new invoices while suspended (it cannot sign in to pay).
- Reinstating does not change the subscription.

### 6.11 The super admin acting on a restaurant's behalf

The super admin can: choose the plan or period for the owner (refused while a paid renewal has a locked pending change, 6.6), upgrade (issuing the upgrade invoice), **Extend** by any number
of days with a reason, issue a correction invoice, void an invoice with a reason, and reverse a payment (7.6). Every action
is audited with who did it and why. **Extend also voids the open renewal, trial-end and upgrade invoices** it makes stale,
in its own transaction; the job reissues the renewal (6.5, "Extend voids the invoices it makes stale").

---

## 7. Invoices and payments

### 7.1 Numbering

`TZS-YYYY-NNNN` (for example `TZS-2027-0012`): one sequence per calendar year, taken under a row lock so two invoices
never share a number, never reused. The counter is updated in the same transaction as the invoice, so a failed
transaction gives its number back and leaves **no gap** (corrected after review). A voided invoice keeps its number, so
the sequence shows every invoice ever issued, voided ones included.

### 7.2 Contents

- Our company name, address, TPN and bank account(s) (**to be supplied by the owner**, kept in one config file).
- The restaurant: business name, phone, email, location. (The app stores no owner name.)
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

Renewal invoices are due on `paid_until` (issued on `paid_until − 6`). Upgrade and correction invoices are due 7 days after issue.
The due date is shown, but **access depends only on `paid_until` and grace**, never on an invoice's due date.

### 7.5 Late payment

Covered in 6.4 and 6.9: within grace or within 30 days of the first expired day (5.3), the period continues from the old
`paid_until`; later, a new period starts on the payment day.

### 7.6 Wrong or reversed payments

- **Recorded on the wrong restaurant or invoice:** **Reverse payment** (super admin, with a reason). The invoice goes back to
  Unpaid and `paid_until`, `plan`, `period` and the `pending_*` fields go back to the values saved with the payment.
  Allowed only if **nothing later depends on it** (changed after review): no later payment, **no later Extend** (a
  reversal would take the extension's days away), and, for an upgrade payment, no payment of the renewal it re-priced.
  When something does depend on it, the screen names it ("An Extend of 10 days was recorded after this payment"). Undo in
  the reverse order: **Reverse Extend** (below), then the payment. A reversal that lowers access ends staff sessions, and
  one that drops the restaurant to Basic starts the wind-down (9.4).
- **Reversing an upgrade payment also undoes what check 2 did (added after review).** The payment row records the renewal
  it voided and the Premium renewal it issued (`voided_invoice_id`, `reissued_invoice_id`, 6.5 check 2). The reversal
  voids **the restaurant's current open renewal**, found by business and not only by the recorded id (Extend or the job may
  have replaced that invoice since), with reason "upgrade payment reversed", and issues one renewal at the restored plan and
  period (never a second open one), so the restaurant is not left on Basic with an open Premium renewal that would set a pending
  Premium nobody chose. If that Premium renewal has already been paid, the upgrade payment is depended on, and the
  reversal is refused.
- **Reversing a difference payment (the locked-renewal row of 6.5) puts back the switch to Basic (added after review).**
  Paying the difference cleared `pending_plan`, and `pending_from` if nothing else was pending. The reversal restores both
  from the `previous_pending_*` values, so the Basic renewal the owner paid for applies and is locked again (6.6). If
  `pending_from` has already come, the restaurant is on Basic at once: the reversal applies the change itself instead of
  leaving it to the job, with `basic_since` = the time of the reversal, so the wind-down gets its full 7 days (9.4). If no
  renewal is open, there is none to void and none is issued.
- **Reverse Extend (added after review).** The mirror of Reverse payment: it restores the `previous_paid_until` saved in
  `subscription_extensions`, with a reason, and is allowed only if no later payment or Extend depends on it. It lowers
  access like any reversal (9.4). Like Extend, it **voids every open renewal, trial-end and upgrade invoice** that moving
  `paid_until` makes stale, and the job reissues the renewal. Audit event `subscription.extend.reverse`, permission `platform:billing.manage`.
- **Amount different from the total (Proposed):** the super admin can record only the full total. A part payment is held
  outside the system until the rest arrives (it is rare at these amounts); an overpayment is noted in the payment's note.
  No credit balance is kept in version 1.

### 7.7 Methods

Bank transfer and the Bhutanese bank apps (the existing `BANK_OPTIONS` list), and Cash. A journal number is required for
everything except Cash, which gets a receipt number we write by hand.

### 7.8 Refunds (Decided 2026-12-27: none)

What is paid is paid. When money came that was not owed (for example a double payment), the super admin reverses the payment and the money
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
- **Upgrade to Premium** (6.5) and **Change next plan** (6.6, 6.7): Basic or Premium, monthly or yearly, from the next renewal.
  Each shows the price or the effect, and when it starts, before confirming. Nothing else (notes on PR 5).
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
| Trial, from the first due-soon day | "Your free trial ends on 14 Feb. Choose your plan and pay invoice TZS-… to keep using Toh Zawa Sho." |
| Due soon | "Your plan renews on 15 Mar. Pay invoice TZS-… (Nu. 1,480.00)." |
| Grace | "Your plan ended on 14 Mar. Pay within N days to keep access." (red) |
| Wind-down after moving to Basic | "You have N open bills from before you moved to Basic. Settle them by 22 Apr." |
| Cancelled (not used, 6.8) | "Your subscription ends on 14 Mar." |

The banner can be hidden for the day but comes back the next day. It links to Billing. A page that stays open checks every
minute, and when someone comes back to it, whether another reminder is due (the plan itself does not change from due soon to
grace).

### 8.3a Screen sketches at 360px (added after review)

Plain-text sketches of the owner's Billing page on a phone (360px, about 38 characters across), one per state, with the
wording to agree before PR 4. They fix **what is shown and in what order**; colours and spacing follow the existing pages
(primary buttons, amber for due soon, red for grace and expired). Desktop is the same content in two columns.

**Trial (before the first due-soon day)**

```text
┌──────────────────────────────────────┐
│ ☰  Billing                       🔔  │
├──────────────────────────────────────┤
│ ┌──────────────────────────────────┐ │
│ │ FREE TRIAL · Premium             │ │
│ │ Ends 14 Feb 2027 · 38 days left  │ │
│ └──────────────────────────────────┘ │
│ Choose your plan for after the trial │
│ ┌──────────────┐ ┌─────────────────┐ │
│ │ Basic        │ │ Premium   ✓     │ │
│ │ Nu. 480 /mo  │ │ Nu. 1,480 /mo   │ │
│ │ Menu, tables,│ │ Everything,     │ │
│ │ waiter call  │ │ staff, orders.. │ │
│ └──────────────┘ └─────────────────┘ │
│ ( Monthly )  ( Yearly · save 15% )   │
│ [        Save my choice          ]   │
│                                      │
│ Invoices                             │
│ No invoices yet.                     │
└──────────────────────────────────────┘
```

**Active (Basic, yearly)**

```text
┌──────────────────────────────────────┐
│ ┌──────────────────────────────────┐ │
│ │ ACTIVE · Basic · Yearly          │ │
│ │ Paid until 14 Jan 2028           │ │
│ └──────────────────────────────────┘ │
│ Your plan includes                   │
│ ✓ Unlimited menu and tables          │
│ ✓ QR codes and QR cards              │
│ ✓ Call a waiter                      │
│ Premium adds staff, orders, payments,│
│ reports and the activity log.        │
│ [   Upgrade to Premium · Nu. 7,550 ] │
│ [   Change next plan               ] │
│                                      │
│ Invoices                             │
│ TZS-2027-0004  Nu. 4,890   Paid  ›   │
└──────────────────────────────────────┘
```

**Due soon** (banner on every owner page, and on Billing)

```text
┌──────────────────────────────────────┐
│ ▌Your plan renews on 15 Mar.         │  amber
│ ▌Pay invoice TZS-2027-0012           │
│ ▌(Nu. 1,480.00).        [ Pay › ]    │
├──────────────────────────────────────┤
│ ┌──────────────────────────────────┐ │
│ │ DUE SOON · Premium · Monthly     │ │
│ │ Paid until 14 Mar · 6 days left  │ │
│ └──────────────────────────────────┘ │
│ Invoice to pay                       │
│ TZS-2027-0012 · Nu. 1,480.00         │
│ Covers 15 Mar – 14 Apr · due 14 Mar  │
│ [ View / Print ]                     │
│ How to pay                           │
│ Bank: <our account, to be supplied>  │
│ Reference: TZS-2027-0012             │
└──────────────────────────────────────┘
```

**Grace**

```text
┌──────────────────────────────────────┐
│ ▌Your plan ended on 14 Mar. Pay      │  red
│ ▌within 4 days to keep access.       │
│ ▌                      [ Pay › ]     │
├──────────────────────────────────────┤
│ ┌──────────────────────────────────┐ │
│ │ GRACE · 4 days left              │ │
│ │ Access stops 22 Mar, 4:00 am     │ │
│ └──────────────────────────────────┘ │
│ (invoice and how to pay, as above)   │
└──────────────────────────────────────┘
```

**Expired** (every owner page redirects here; no sidebar items except Billing and Profile)

```text
┌──────────────────────────────────────┐
│ ☰  Billing                           │
├──────────────────────────────────────┤
│  Your plan ended on 14 Mar. Access   │
│  stopped on 22 Mar.                  │
│  Your menu, tables and records are   │
│  safe. Pay to reopen everything,     │
│  with the same QR codes.             │
│                                      │
│ Invoice to pay                       │
│ TZS-2027-0012 · Nu. 1,480.00         │
│ [ View / Print ]                     │
│ How to pay …                         │
└──────────────────────────────────────┘
```

**What a guest sees when the restaurant is expired**

```text
┌──────────────────────────────────────┐
│            [restaurant logo]         │
│                                      │
│   This menu is not available         │
│   right now.                         │
│                                      │
│   Please ask the staff.              │
└──────────────────────────────────────┘
```

**Staff sign-in when the plan has no staff or has expired**

```text
┌──────────────────────────────────────┐
│ ⚠ Your restaurant's subscription has │
│   ended. Ask the owner.              │
│   (or: Your restaurant's plan does   │
│   not include staff accounts.)       │
└──────────────────────────────────────┘
```

**Super admin: Record payment**

```text
┌──────────────────────────────────────┐
│ Record payment                    ✕  │
│ TZS-2027-0012 · Café Example         │
│ Premium · Monthly · 15 Mar – 14 Apr  │
│ Amount due        Nu. 1,480.00       │
│ Date paid    [ 12 Mar 2027      ▾ ]  │
│ Method       [ BoB mBoB         ▾ ]  │
│ Journal no.  [ 1234567           ]   │
│ Amount       [ 1480.00           ]   │
│ Note         [                   ]   │
│ Paid until will become 14 Apr 2027.  │
│ [ Cancel ]        [ Record payment ] │
└──────────────────────────────────────┘
```

These are for agreeing content. The final look is checked in the browser at 360px and on desktop in PR 4, as for every
UI change.

### 8.4 The expired screen

An owner who signs in while expired lands on Billing with a full-width notice: "Your plan ended on 14 Mar. Access
stopped on 22 Mar. Your menu, tables and records are safe. Pay invoice TZS-… to reopen." (One wording everywhere: the
plan **ends** on `paid_until`, and access **stops** at 04:00 on `paid_until + 8`, here 22 Mar.) Every other owner page redirects here.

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
- The Waiter calls panel on the Tables page (`WaiterCallsPanel`) uses the same data. PR 0 adds it.

### 9.4 Staff sign-in and running screens

- Staff sign-in (password and Google) is refused for a Basic or expired restaurant with a clear message:
  "Your restaurant's plan does not include staff accounts" or "Your restaurant's subscription has ended. Ask the owner."
- On the switch to Basic or to Expired, neither of which has a write at the moment it happens (the switch to Basic is a
  date, `pending_from`, 6.3), the daily job ends staff sessions of restaurants that switched or expired since its last
  run, like suspension does; until then (at most a minute after 04:00, since the tick runs every minute) any action they
  try is refused by the plan check anyway. **Writes by a person that lower access at once (added after review).**
  A downgrade chosen by the owner or the super admin is always a pending change (6.6, 6.11), so it never does. But
  **reversing a payment or an Extend (7.6)** can: reversing an upgrade payment restores `previous_plan` (Premium to Basic),
  and reversing a renewal payment or an Extend moves `paid_until` back, possibly into Grace or Expired. These writes **end staff sessions, drop the
  guest caches and write the audit event in their own transaction** (when `isEnforced()`, 12.9), like suspension does,
  without waiting for the job. **A reversal that drops a restaurant to Basic also starts the 7-day wind-down**
  (`basic_since` = the time of the reversal), so bills opened while it was Premium can still be settled. As a second
  line of defence the orders stream and the staff sign-in re-check use `effectivePlan`, not only the session, so a stream
  that is already open closes within one tick even if a write forgot to end the session.
- **Kitchen and bar screens have no sidebar.** The station screen (#249) is a slim top bar with a profile button. The
  sign-in message above fits it; the sidebar filter in 9.10 does not apply to those roles, so PR 4 changes nothing there.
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
- **Downgrade:** happens on the day; open visits are settled by the owner in the 7-day wind-down (6.6).
- **Expiry:** happens at 04:00, when guests are rare. A guest with an open visit then sees "not available"; the visit's
  orders stay in the database. (A restaurant has had 14 days of banners before this.)

### 9.7 Orders, stations, payments and reports in Basic and when expired

Not reachable (server refuses, sidebar hides), except the 7-day wind-down for bills open at the switch to Basic (6.6).
Nothing is deleted. Business days and Close day stop; when Premium returns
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
(question 17.3).

---

## 11. Emails and notices

Sent from a queue (`billing_notices`) by the once-a-minute tick, like invites (`invite_deliveries`,
`lib/auth/invite-delivery.ts`): written in the same transaction as the change or by the daily job, claimed with a lease,
retried with a growing wait, never sent twice. Period notices are unique on `(business_id, kind, for_paid_until)`;
"invoice issued" is unique per invoice and "payment received" per payment (12.2), and every insert is
`ON CONFLICT DO NOTHING`, so a duplicate notice can never abort a payment (an upgrade payment does not move `paid_until`).

| Email | When | To |
|---|---|---|
| Trial started | business created, only from the go-live date (before it there is no trial, 12.2) | owner |
| Invoice issued | any invoice | owner |
| Renews in 7 days | with the renewal invoice, on `paid_until − 6` | owner |
| Plan ended (grace starts) | first grace day | owner |
| Access stopped | first expired day | owner |
| Payment received | payment recorded | owner |
| Pending change requested | owner chooses a change | our support address (`SUPPORT_EMAIL`) |

- Templates live in a new file `lib/email/billing.ts`, calling the existing `sendEmail`. The SMTP setup in
  `lib/email/service.ts` is **not** touched.
- **Email sending is paused until the new sender exists.** The banner is the reminder that works from day one. Queued
  emails older than 3 days are dropped instead of sent late (a "renews in 7 days" mail arriving after expiry is wrong).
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
  pending_plan       text  null | 'basic' | 'premium'      -- the owner's choice for the next renewal
  pending_period     text  null | 'monthly' | 'yearly'
  pending_from       date  null    -- first day of the paid renewal that carries the pending change; set when that
                                   -- renewal's payment is recorded (old paid_until + 1); null until then (6.3)
  CHECK (pending_from IS NULL OR pending_plan IS NOT NULL OR pending_period IS NOT NULL)   -- the invariant below
  cancelled_at       timestamptz null
  basic_since        timestamptz null                      -- when the switch to Basic happened; starts the 7-day wind-down
  expiry_handled_for date  null    -- the paid_until whose expiry the daily job has already handled (12.8 step 3)
  renewal_day        smallint null -- 29 to 31: the day new periods start on (5.2, migration 067); null: the day after paid_until
  created_at, updated_at

billing_settings                 one row
  go_live_on         date  null    -- null until PR 8; while null or in the future, the trigger gives new businesses
                                   -- the 2099 row instead of a trial (below)

subscription_invoices            never deleted; paid or void, never edited after
  id uuid PK, number text UNIQUE ('TZS-YYYY-NNNN'), business_id
  kind               'trial_end' | 'renewal' | 'upgrade' | 'correction'
  plan, period, covers_from date, covers_to date
  continues_period   bool  true: continues the old period (covers_from = paid_until + 1); false: starts a new period
                           on the payment day (the 6.9 reissue, a reopen after 30 days); the payment check reads it
  priced_paid_until  date  the subscription's paid_until when this invoice was priced; payments are checked
                           against it (6.5, "An invoice must still describe the subscription")
  amount, credit, gst_rate (0), gst_amount (0), total   numeric(10,2)
  description        text null   -- what a correction is for; the other kinds say it with their plan and dates (migration 067)
  CHECK (total > 0 OR kind = 'correction')             -- a free invoice never unlocks anything (6.5)
  issued_at, due_on, issued_by (null = the daily job)
  status             'unpaid' | 'paid' | 'void'
  void_reason, voided_by, voided_at
  UNIQUE (business_id) WHERE kind IN ('trial_end','renewal') AND status = 'unpaid'   -- one open renewal

subscription_payments            a reversal is marked on the payment row, never a new row (decided after review)
  id, invoice_id, paid_on date, method, journal_number, amount, note
  previous_paid_until date, previous_plan, previous_period,
  previous_pending_plan, previous_pending_period, previous_pending_from,
  previous_renewal_day, previous_cancelled_at             -- what a reversal restores (the last two from migration 067)
  voided_invoice_id, reissued_invoice_id                  -- null; set by an upgrade payment (6.5 check 2) so a reversal can undo it (7.6)
  recorded_by, recorded_at, reversed_at, reversed_by, reversal_reason
  UNIQUE (invoice_id) WHERE reversed_at IS NULL           -- at most one live payment per invoice;
                                                          -- after a reversal the invoice can be paid again

subscription_extensions          every Extend, with reason
  id, business_id, days, reason, previous_paid_until, previous_renewal_day (067), by, at

invoice_counters                 (year PK, last_number), locked FOR UPDATE when numbering

billing_notices                  the email queue
  id, business_id, kind, for_paid_until, invoice_id null, payment_id null, attempts, next_attempt_at, lease_until, sent_at, dropped_at
  UNIQUE (business_id, kind, for_paid_until) WHERE invoice_id IS NULL AND payment_id IS NULL
                                               -- PARTIAL: only the period kinds (renews in 7 days, plan ended, access
                                               -- stopped, trial started). "Invoice issued" and "payment received" rows
                                               -- leave for_paid_until null, so an upgrade payment (which does not move
                                               -- paid_until) can never collide with an earlier row and have its email
                                               -- silently dropped by ON CONFLICT DO NOTHING
  UNIQUE (kind, invoice_id)                    -- "invoice issued": one per invoice
  UNIQUE (kind, payment_id)                    -- "payment received": one per payment, so a re-recorded payment and an
                                               -- upgrade payment (which does not move paid_until) never collide
  Every insert is ON CONFLICT DO NOTHING, so a duplicate notice can never fail or roll back a money write.
```

- **Trigger** `AFTER INSERT ON business_information`: inserts the subscription as Premium monthly.
  **If `billing_settings.go_live_on` is set and today is on or after it** (after go-live), it is a trial:
  `trial_ends_on = paid_until = public.billing_today() + 2 months − 1 day`. **Otherwise** (before go-live, the state of
  PRs 1 to 7) it is the same row as the backfill: `paid_until = 2099-12-31`, no trial. (`app/api/info-setup/route.ts` is
  the only place a business is created, and it is not one transaction today, so a trigger is safer than app code.)
  This is why the banner, invoices and emails of PRs 3 to 6 can ship before enforcement without touching a real
  restaurant: a 2099 row never reaches its due-soon window. TEST restaurants are rehearsed by editing their dates by
  hand (`docs/test-restaurant.md`); nothing else is.
- **Backfill**: every existing business gets a row as **Premium, `paid_until = 2099-12-31`, no trial**, so the migration
  changes nothing for anyone. The live restaurants are moved later on purpose (section 13).
- **`effectivePlan` and `pending_from`:** each pending column counts **on its own** (changed after review).
  `effectivePlan(sub, today)` is `pending_plan` when `pending_from` is set, `today >= pending_from` **and `pending_plan` is
  not null**, otherwise `plan`; the period is worked out the same way from `pending_period`. **Invariant:** `pending_from`
  is set only while at least one of `pending_plan` / `pending_period` is set, and is cleared when both become null. The
  `CHECK` in the table above enforces it. The effective plan is derived from dates, like the state, so
  there is no gap between the first Basic day and the next job run. **Every plan check uses `effectivePlan` and never
  reads `subscriptions.plan` (or `period`) directly** (added after review): `requirePermission`, `assertEntitled`, the
  staff sign-in refusal, the guest-page rule, the page guard, the sidebar and settings filters, the outbox skip and the
  banner. One stray read of `plan` would bring the early-renewal gap back, so `plan` is read only by `effectivePlan`,
  the payment and upgrade transactions and the daily job; a lint rule or a test greps for any other use. The daily job (12.8 step 4) then **promotes** the
  change: it copies each **non-null** `pending_*` value to `plan` or `period` (a null one leaves the column as it is),
  clears `pending_*` and `pending_from`, sets `basic_since` for a
  downgrade and ends staff sessions. Promoting changes nothing `effectivePlan` already said. `basic_since` is set to
  **04:00 Bhutan time on `pending_from`**, not to the time the job ran, and until the job has run the code derives the
  same value from `pending_from`, so the wind-down check (12.5 step 3) gives the same answer before and after. (A reversal
  that drops a restaurant to Basic uses the time of the reversal instead, 7.6 and 9.4, and a Basic renewal paid after its period
  began uses the time of the payment, 6.3.) A payment recorded before the job has run promotes a change whose day has come in
  its own transaction, whether or not `SUBSCRIPTIONS_ENFORCED` is on, so a price is never worked out from the old plan.
- Check constraints on every enum-like column; `covers_to >= covers_from`; `total = amount − credit + gst_amount`.
- `schema.sql` / the local schema docs are updated to match, as for every migration.

### 12.3 Prices and plan rules in code

- `lib/plans/prices.ts`: the price table. Copied onto every invoice, so a later price change never alters old invoices.
  Existing subscribers keep their price until the next period they start after a change (Proposed: and get 30 days'
  notice). A "period they start" is a renewal, an upgrade's new period, or a reissue after a long lapse (6.9); a
  period already invoiced keeps the price on its invoice.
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
   has ended". The refusal is **not** logged as access denied (changed in PR 3): a Basic owner opening a Premium page is not a
   security event, and it would fill the "Sign-ins and refusals" list.
3. `assertEntitled`: re-reads the subscription `FOR SHARE` inside money transactions, so a downgrade and a payment cannot
   interleave.
   **The wind-down is decided in two steps (clarified after review).** `requirePermission` knows only a permission name,
   never an order, so it cannot say "this order is allowed". It does the coarse step only: for a restaurant inside its
   7-day wind-down (`basic_since` within 7 days and the switch not undone), it lets exactly four permissions through that
   Basic would otherwise refuse: `payment:record`, `payment:combine`, `session:write-off` and `receipt:view`. Everything
   else stays refused. The fine step is where the order is known: the services that already call `assertEntitled` inside
   their transaction (`lib/orders/payment.ts`, `lib/orders/combined-payment.ts`, `lib/sessions/service.ts`) pass the
   **order ids they have locked** in the `Entitlement`, and for a wind-down restaurant `assertEntitled` refuses any order
   that was created at or after `basic_since` or is already paid or written off ("This order is not part of the bills you
   can still settle"). A Premium restaurant skips this step at no extra cost, like `can()` does today.
   Without the fine step, the four open permissions would let a Basic restaurant keep taking new payments for 7 days.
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
| `billing:manage` | owner; grantable to restaurant admin | upgrade, choose the next plan |
| `waiter-call:configure` | owner, restaurant admin | split from `settings:manage` |
| `platform:billing.view` | super admin, platform admin | super-admin Billing page |
| `platform:billing.manage` | super admin; grantable to platform admin | record, reverse, issue, void, extend, change plan |

Each new server action and route is added to `lib/auth/entry-points.ts` with its permission.

### 12.7 Audit events

`subscription.trial.start`, `subscription.invoice.issue`, `subscription.invoice.void`, `subscription.payment.record`,
`subscription.payment.reverse`, `subscription.plan.change`, `subscription.change.request`, `subscription.cancel`,
`subscription.extend`, `subscription.extend.reverse`, `subscription.expire` (written by the daily job when it notices an expiry, as the system actor).
Each one is added to `lib/audit/events.ts` and `lib/audit/coverage.ts`.

### 12.8 The daily billing job

Added to `runDailyHousekeeping`, claimed once a day in SQL, run after 04:00 Bhutan time. Idempotent: running it twice
changes nothing. Steps 3 and 4, and the "ended" and "stopped" emails in step 2, run only when `isEnforced()` (12.9).

1. Issue the trial-end or renewal invoice for every subscription whose due-soon window starts today or earlier
   (`billing_today() >= paid_until − 6`) and which has no open renewal invoice (an Extend voids the stale one, 6.5, so the
   rule never leaves a restaurant stuck). Skip cancelled and suspended restaurants.
2. Queue the due-soon email (always), and the ended and access-stopped emails (enforced only). Unique keys stop duplicates.
3. For every restaurant that is expired and whose `expiry_handled_for` is not its current `paid_until` (so "became
   expired since the last run" has a record to compare with, and a missed day, a restart, or turning the flag on in PR 8
   gives the same result as a normal run): end staff sessions, drop guest caches, write `subscription.expire`, then set
   `expiry_handled_for = paid_until`. Paying (or extending, or reversing) changes `paid_until`, so the next expiry is
   handled again. With the flag off the step is skipped and the column stays empty.
4. Promote pending changes whose `pending_from` has come (12.2: copy the non-null values to `plan` and `period`, set `basic_since`, end staff
   sessions for a downgrade); end wind-downs whose 7 days are over. No retries: the switch never waits (6.6).
5. Log a one-line summary (counts only).

### 12.9 Kill switch

An env flag `SUBSCRIPTIONS_ENFORCED` (default **off**). It lets PRs 1 to 7 ship and be used safely, and gives a one-line
rollback if enforcement misbehaves on production. Turned on in PR 8.

**The flag gates every consequence of a subscription running out or shrinking, not only the permission check**
(changed after review). With the flag off:

| Area | Flag off | Flag on |
|---|---|---|
| `requirePermission`, `assertEntitled`, page guard, staff sign-in | `effectivePlan` is Premium for everyone; nothing refused | as section 12.5 |
| Guest pages | normal menu and ordering; never "not available" | Basic and expired rules (9.5) |
| Daily job: ending staff sessions, dropping caches for newly expired restaurants | **skipped** | runs (12.8 step 3) |
| Daily job: applying pending downgrades | **skipped**; the pending change waits | runs (12.8 step 4) |
| `subscription.expire` audit event | **not written** | written |
| Outbox skip for non-Premium restaurants (9.8) | **not applied**; push works for everyone | applied |
| Emails "plan ended", "access stopped", "moving to Basic" | **not queued** | queued |
| Banner | trial and due-soon wording only; never the grace, expired or downgrade wording | all states |
| Issuing invoices, recording payments, the due-soon email, the Billing pages | **run** (so they can be rehearsed) | run |

**Why the rows that run with the flag off cannot reach a real restaurant (added after review).** They run for any
subscription whose due-soon window has started. Until go-live (PR 8) the trigger gives every new real restaurant the
2099 row (12.2), exactly like the two live ones, so none of them ever reaches a due-soon window: no invoice, no banner,
no email. Only TEST restaurants, whose dates are edited by hand to rehearse, see them. There is no second flag; the date
in `billing_settings.go_live_on` and the 2099 rows are the guard, and PR 8 is the only place either changes.

One helper, `isEnforced()`, is the only place the flag is read, and every row above calls it. A database test proves it:
flag off, a restaurant past `paid_until + 7` with a signed-in waiter, run the daily job twice, then assert the waiter's
session is still there, the menu cache was not dropped, no `subscription.expire` row exists, no "plan ended" or
"access stopped" email is queued, and a staff action still succeeds. A second test covers the new-restaurant case: with
`go_live_on` null, create a business through the trigger, move `billing_today()` forward 3 months, run the job: the row
is `paid_until = 2099-12-31`, no invoice, no banner, no email.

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
4. **Set the go-live date** (`billing_settings.go_live_on`, 12.2). From that date the trigger gives new restaurants the
   2-month trial. **Start trials for the restaurants created since PR 1** (they have the 2099 row and are neither A nor B):
   set `trial_ends_on = paid_until = go_live_on + 2 months − 1 day`, one audited step per restaurant, so none of them
   loses part of the two months.
5. Fill in our own details (`lib/plans/company.ts`): without them no renewal is issued. Turn on `BILLING_EMAILS_ENABLED` once the new
   sender address works.
6. Turn on `SUBSCRIPTIONS_ENFORCED`. Guest pages are cached for up to 15 minutes, so a menu can show the old plan's buttons that
   long; the server refuses them from the first second.
7. Their first invoices are issued on the first due-soon day before that date, like any renewal.

Restaurants approved but not yet set up at launch get the trial when they finish setup (6.2). Pending signups go through
the new flow.

---

## 14. Security and abuse

- Owners can never set their own plan, `paid_until` or invoice status. (The owner's Upgrade and Change next plan only issue
  an invoice or record a pending change; access is only ever **gained** when a super admin records a payment or extends, and only ever **lowered** by a super
  admin's reversal (7.6) or by the daily job.) Every write that does is `platform:billing.manage`.
- The owner's Billing page shows only their own business (the business comes from the signed-in user, never the request,
  as everywhere else). Invoice pages check the business on the server; an invoice id from another restaurant is "not found".
- Trial abuse by signing up again: handled at approval (6.1).
- A payment cannot be recorded twice (12.10). Reversals need a reason and are audited.
- The plan check fails closed: if the subscription cannot be read, the request is refused, except platform staff.

---

## 15. Testing plan

**Unit (Vitest)**

- `subscriptionState` and `effectivePlan` on every boundary: trial day 1, the day before and on each of `paid_until − 7`,
  `paid_until − 6`, `paid_until`, `paid_until + 1`, `paid_until + 7`, `paid_until + 8`; **every day from `paid_until − 10`
  to `paid_until + 10` is in exactly one state** (no day in two states or in none); the 04:00 cut-over (03:59 and 04:00); month ends
  (31 Jan, 29 Feb); cancelled; enforcement off.
- `prorate`: same period, change of period, last day (charges exactly one day), first day, more than one period left;
  refuses `days_left <= 0` (Grace, Expired); never returns 0 or less.
- The upgrade-by-state table (6.5): one case per row.
- `PERMISSION_PLAN` is complete and Basic is exactly the agreed list.
- Invoice totals and number format.

**Database (`npm run test:db`)**

- The trigger: with `go_live_on` null or in the future, a new business gets Premium to 2099-12-31 and no trial; with
  `go_live_on` reached, it gets a 2-month trial. The backfill gives existing businesses Premium to 2099.
- **Early renewal (6.3):** Premium paid to 14 Mar, Basic renewal paid on 9 Mar: `paid_until` is 14 Apr, `effectivePlan`
  is Premium on 14 Mar and Basic on 15 Mar (before and after the daily job has promoted it), staff keep working and orders can be taken
  through 14 Mar, and `basic_since` is 04:00 on 15 Mar. A Basic renewal paid in Grace (on 18 Mar) is Basic at once. A
  period change paid early applies from the first day of the new period. Reversing the early payment restores
  `plan`, `paid_until` and every `pending_*` field.
- **Locked pending change (6.5, 6.6):** Basic renewal paid early (Premium to 14 Mar, `pending_from` 15 Mar), then undo:
  refused; then upgrade: an `upgrade` invoice for the price difference on the renewal period is issued, and once paid
  `pending_plan` is cleared and the restaurant is Premium on 14, 15 and 16 Mar. A paid `pending_period` and its
  `pending_from` stay; `pending_from` is cleared only when both pending values are null. Unpaid, Basic still
  starts on 15 Mar. An upgrade while the Basic renewal is unpaid clears the pending change and charges nothing.
  Reversing the renewal payment unlocks it.
- **Payment order (6.5, "An invoice must still describe the subscription"):** in each case, assert the plan after both
  payments is priced consistently (Premium only for periods paid at the Premium price) and that a refused payment
  changes nothing.
  - **A, upgrade first:** Basic to 14 Mar; upgrade issued 3 Mar, Basic renewal issued 8 Mar, upgrade paid 10 Mar (the
    open renewal is voided and reissued for Premium), renewal paid 12 Mar: the renewal paid is the Premium price and
    Premium covers 15 Mar to 14 Apr.
  - **B, renewal first:** Basic renewal paid 9 Mar, then the old upgrade (`priced_paid_until` 14 Mar): refused;
    "Void and reissue from today" issues an upgrade for the difference on the renewal period; paid, Premium continues.
  - **C, upgrade paid late:** upgrade paid after `paid_until`: refused; Grace and Expired use a normal Premium invoice.
  - A renewal paid when `covers_from` is not `paid_until + 1`: refused. A renewal for a different plan sets `pending_*`
    from the invoice, not from the owner's earlier choice, and only in the columns that differ.
- **Extend (6.5, 6.11):** a renewal issued on 8 Mar, Extend by 10 days on 10 Mar: the open renewal is void ("period changed
  by an extension"), a new renewal is issued once on the job's next run when due, and it can be paid; an open upgrade is
  void and not reissued; `pending_from` does not move. Also: Extend from Grace or Expired back to Active, and Extend on a
  restaurant with no open invoice.
- **Invoices that start a new period (6.5 check 3):** the 6.9 reissue after 30 days and "Choose a plan and reopen"
  after 30 days each pay successfully with `covers_from` on the payment day and `paid_until` set to the new period's end;
  an invoice that continues the old period is still refused when `covers_from <> paid_until + 1`.
- **Money already received (6.5):** reissued total equal, higher and lower than the amount received: recorded against the
  reissued invoice, left unpaid for the difference (or "Honour the old price", audited), recorded with the overpayment
  in the note.
- **Stale difference invoice (6.5 check 1):** Basic renewal paid early, upgrade issued for the renewal period (`covers_from`
  = `pending_from`); paid before `pending_from`: accepted; paid on or after `pending_from`: refused, and the reissue is
  priced pro-rata for the days left on Basic.
- **Reversal after an Extend (7.6):** renewal paid (`paid_until` 14 Apr), Extend 10 days (24 Apr), reverse the payment:
  refused with the Extend named; **Reverse Extend** first (back to 14 Apr), then the payment reversal works. The same
  for a later payment. Reverse Extend is refused if a later payment or Extend depends on it.
- **Reversing an upgrade payment (7.6):** the Premium renewal check 2 issued is voided and a renewal at the restored plan
  and period is issued, so no pending Premium is set when it is paid; if the Premium renewal was already paid, the
  reversal is refused.
- **Period change kept by check 2 (6.5):** owner chose yearly for the next renewal and presses Upgrade; the upgrade
  payment clears only `pending_plan`, and the reissued Premium renewal is yearly.
- **Trial-end invoice (6.5 check 3):** `continues_period = true`; refused when `covers_from <> paid_until + 1`; sets
  `pending_*` from the invoice.
- **Grace and Expired invoice (6.5):** the Premium invoice is kind `renewal`, applies check 3 within 30 days of the first
  expired day, and is the 6.9 reissue after; Premium applies at once when paid.
- **Locked change and the super admin (6.6, 6.11):** the super admin's plan or period choice is refused while a paid
  renewal has a locked pending change.
- **Extend and money already received (6.5):** Extend with an amount entered for a voided invoice reissues it at once and
  records the amount under the equal, higher and lower cases.
- **Notice keys:** an upgrade payment's "payment received" is queued and sent even when `paid_until` equals an earlier
  period notice's `for_paid_until`; no period-kind row collides with an invoice or payment row.
- **Upgrade from a locked renewal (6.5, 12.2):** Basic renewal paid early with the same period, and again with yearly
  chosen; the difference is paid; cross `pending_from`: `effectivePlan` stays Premium, the period is the paid one, and
  the job promotes without error. With the same period, `pending_period` and `pending_from` are null once the difference
  is paid and the owner can choose another period at once; with yearly, that choice is refused until `pending_from`. The
  database check refuses `pending_from` with both pending columns null.
- **Renewal paid before the job has promoted an earlier change (6.5 check 3):** a change to Basic yearly has reached its
  `pending_from` but is not promoted; a renewal for Basic yearly, and one for Premium yearly, is paid: the plan and
  period in force do not fall back to the old ones on any day.
- **Reversing a difference payment (7.6):** before `pending_from`: `pending_plan` and `pending_from` are back, the change is
  locked, and Basic starts on its day. After `pending_from`: Basic at once, staff sessions end, and the wind-down runs
  7 days from the reversal. In both, no renewal is issued when none was open.
- **Check 1 at the day boundary:** the locked-row difference is accepted at 03:59 Asia/Thimphu on `pending_from`
  (still the day before) and refused at 04:00.
- **Reverse Extend and stale invoices (7.6):** a renewal issued after an Extend is voided by Reverse Extend and reissued
  by the job, and the new one can be paid.
- **Reversal with a replaced renewal (7.6):** the Premium renewal from check 2 has since been replaced; reversing the
  upgrade voids the current open renewal and leaves exactly one.
- **Notices cannot break money:** two payments with the same `paid_until` (an upgrade, a payment re-recorded after a
  reversal) each queue their own "payment received"; a forced duplicate notice insert does not fail the payment.
- **Reversals that lower access (9.4):** reversing an upgrade payment (Premium to Basic) ends staff sessions and starts the
  wind-down; reversing a renewal into Expired ends sessions; an open orders stream closes within one tick.
- **Expiry handled once (12.8 step 3):** a missed day, a restart, and turning the flag on after the expiry all give the
  same result as a normal run; `expiry_handled_for` is set; a later payment and a new expiry are handled again.
- **The 30-day anchor:** a payment on first expired day + 30 continues the period, + 31 starts a new one; for a
  cancelled subscription the first expired day is `paid_until + 1`.
- **Trial (6.3):** Basic chosen and the trial-end invoice paid on trial day 50: Premium to the last trial day, Basic from
  the next; `pending_from = trial_ends_on + 1`.
- **One source of truth:** a test (or a lint rule) fails if any file other than `lib/plans/state.ts`, the payment and
  upgrade transactions and the daily job reads `subscriptions.plan` or `period` directly.
- Basic: cannot create an order, record a payment, open the dashboard, add staff, turn on phone ordering; can edit the
  menu, add a table, answer and configure waiter calls, receive calls through `/api/staff/attention`.
- Expired: everything refused except Billing and Profile; staff sign-in refused; guest endpoints refuse.
- Premium: unchanged (every existing DB test still passes with enforcement on).
- Record payment extends from the old `paid_until`; late within 30 days keeps the period; later starts today.
- Reverse payment restores `paid_until`; a reversal with a later payment is refused.
- Two concurrent record-payments: one wins.
- The daily job twice in a row issues each invoice and email once.
- Downgrade with an open order switches on `pending_from` without waiting; the order is then in the wind-down list.
- Only if cancelling is built (6.8). Cancelled restaurant: no renewal invoice is issued; **Choose a plan and reopen** issues one; undoing a cancellation
  before `paid_until` brings the normal renewal invoice back.
- Audit coverage passes with the new events.
- **Kill switch (12.9):** flag off, a restaurant past `paid_until + 7` with a signed-in waiter; run the daily job twice;
  the session is kept, no cache drop, no `subscription.expire`, no "ended" or "stopped" email, a staff action succeeds.
  Flag on, same setup: the session is gone, the email is queued once.
- `public.billing_today()` and `billingToday()` agree at 03:59 and 04:00 Bhutan time, at a month end and a year end.
- An invoice with `total <= 0` cannot be paid and cannot extend `paid_until`.
- A payment reversed and then recorded again on the same invoice: allowed; two live payments on one invoice: refused.
- Late payment more than 30 days after the first expired day: "reissue from today" voids the old invoice, issues and pays the new one
  in one transaction; a failure in the middle leaves nothing changed. With a changed price list the new invoice uses the
  current prices; "Honour the old price" keeps the old amounts and is audited.
- Wind-down: after the switch to Basic, an order open before the switch can be paid, written off and closed; a new order
  cannot be created; an order created after the switch is refused by `assertEntitled` even though `requirePermission`
  let the permission through (a payment, a combined payment and a write-off are each tested); an order already paid
  cannot be paid again; a Premium restaurant is untouched; after 7 days none can.
- The renewal invoice, the banner and the email all start on `paid_until − 6`, and the job issues it exactly once.

**Manual, on local then on the TEST Cafe restaurant (`docs/test-restaurant.md`)**

A checklist in the PR for each state, signed in as owner, waiter, kitchen and as a guest on a phone: trial, choosing Basic,
due-soon banner, grace banner, expiry at 04:00 (moved by editing dates in the local database), paying again, upgrade with
the right charge, downgrade with an open table, cancel and undo, printing an invoice at A4, the Billing pages at 360px wide.

---

## 16. Pull requests, each safe to ship alone

| # | Change | Visible change |
|---|---|---|
| 0 | **Calls list on the Tables page**; `/api/staff/attention` and the stream accept `waiter-call:answer` | Owners see calls on Tables |
| 1 | Migration (tables, `billing_settings`, trigger giving 2099 rows until go-live, backfill), `lib/plans/*`, `PERMISSION_PLAN`, `waiter-call:configure` split, `upload-image` moved to permissions | None |
| 2 | Enforcement (12.5) behind `SUBSCRIPTIONS_ENFORCED` (off), with the database tests | None (flag off) |
| 3 | Super-admin Billing page, invoices, record and reverse payment, extend, void, change plan, printable invoice, audit events | Super admin can manage subscriptions |
| 4 | Owner Billing page, banner, expired screen, sidebar and settings by plan, Settings "Billing" group renamed "Checkout" | Owners see their plan |
| 5 | Owners upgrade (pro-rata) and choose the plan of the next renewal, also in the trial (the simple version: see the notes on PR 5) | Owners can change plans |
| 6 | Daily billing job and the email queue with templates; consequences gated by `SUBSCRIPTIONS_ENFORCED` (12.9) | Invoices and due-soon reminders run themselves; nobody loses access |
| 7 | Trial run on TEST Cafe (`docs/subscription-pilot.md`): the checklist, and a script that moves its dates | None |
| 8 | "No trial" on approval, move the two live restaurants, set the go-live date, start trials for restaurants created since PR 1, turn enforcement on in production (13) | Subscriptions are live |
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
| 2026-12-27 | Owners can only upgrade now, or choose the plan of the next renewal: no cancel button, no refunds, no change between monthly and yearly in the middle of a period |

**Open (need an answer before the PR named)**

1. **Our invoice details:** company name, address, TPN, bank account(s), signatory. *(Owner to supply; before PR 3.)*
2. **Free period for the two live restaurants:** until which date? *(Before PR 8.)*
3. **Data of expired restaurants:** keep indefinitely until asked (10)? *(Before PR 8.)*

**Proposed in this plan, for reviewers to confirm or challenge**

- The trial starts when setup is finished, not at approval (6.1), and only from the go-live date; before it new restaurants get the 2099 row (12.2).
- The billing day starts at 04:00 Bhutan time (5.2).
- Downgrades and period changes start on the first day of the paid renewal period (`pending_from`), never on the payment day (6.3, 6.6, 6.7).
- Once a renewal is paid, its pending change is locked; only an upgrade (price difference on that period) can override it (6.5, 6.6).
- A downgrade switches on the day with no waiting; a 7-day wind-down settles the bills that were open (6.6).
- Upgrade in Grace or Expired is a normal full-period invoice; an upgrade removes a cancellation and clears a pending downgrade (6.5).
- Late payment: within 30 days of the first expired day the period continues; later a new period starts (5.3, 6.9).
- A payment is refused when its invoice no longer describes the subscription; an upgrade payment re-prices the open renewal (6.5).
- Extend voids the open renewal, trial-end and upgrade invoices it makes stale; an overpayment on a reissue is refunded outside the system (6.5).
- Suspension does not pause the clock (6.10).
- Full payments only in version 1 (7.6).
- Settings "Billing" group renamed "Checkout" (8.1).
- Push notifications are Premium, including for the owner (9.1).
- Kill switch `SUBSCRIPTIONS_ENFORCED`, off until PR 8 (12.9).
