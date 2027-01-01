# The subscription trial run (PR 7)

Before the plans are switched on for everyone (PR 8), one restaurant goes through all of it: **TEST Cafe**
(`docs/test-restaurant.md`). First on your own computer, then on the live server. It takes about an hour, plus one step that
waits for the next morning.

Waiting for a plan to end takes weeks, so a small script moves the dates: `db/ops/set-test-subscription.sql`. It refuses every
restaurant whose name does not start with TEST (on a dev database it takes any). The super admin pages cannot do this on
purpose: there, an end date is today or later.

## 1. On your computer

Start Docker Desktop, then the app with the plans switched on. The switch lasts only as long as this window:

```powershell
$env:SUBSCRIPTIONS_ENFORCED = "true"
npm run dev -- -p 3001
```

In a second window, choose the state (here `grace`), and reload the page:

```powershell
Get-Content -Raw db/ops/set-test-subscription.sql | docker exec -i <db container> psql -q -U <db user> -d <db name> -v ON_ERROR_STOP=1 -v owner_email=<owner e-mail> -v state=grace
```

Read the lines that start with `NOTICE`. The first names the database, and says which restaurants the script accepts there. The
second says how the restaurant **was**: write it down if you want to go back to it.

## 2. On the live server

**Before:** the version with PRs 0 to 6 is deployed, and TEST Cafe is set up with its kitchen and waiter logins.

1. **Look first.** Run the script with `state=check`. It changes nothing. Go on only when all three `NOTICE` lines are right:
   - The first says *"only a restaurant whose name starts with TEST is accepted"*. If it says **ANY restaurant is accepted**, stop:
     the live database has a name like a dev one, and nothing protects a real restaurant from a wrong e-mail.
   - The second starts with *"TEST Cafe was:"*. Any other name is the wrong restaurant, even one that starts with TEST. Look at
     this line every time you run the script.
   - The third says *"Every other restaurant is on Premium without an end date: switching the plans on changes nothing for
     them."* If it says **DO NOT SWITCH THE PLANS ON**, stop: the restaurants it names would lose something.

   ```powershell
   Get-Content -Raw db/ops/set-test-subscription.sql | ssh <server> "docker exec -i tohzawasho-db psql -q -U <db user> -d <db name> -v ON_ERROR_STOP=1 -v owner_email=<test owner e-mail> -v state=check"
   ```

2. **Switch the plans on:** `SUBSCRIPTIONS_ENFORCED=true` in `app/.env` on the server, then `docker compose up -d` in `app/`. The app
   restarts, so do it when no restaurant is busy.
3. Go through the checklist below.
4. **Switch them off again:** empty the value, `docker compose up -d`. They go on for good in PR 8. Do it the same day, unless you
   also do the overnight step at the end of the checklist: then do it the next morning.

Until go-live (PR 8) every new restaurant also starts on Premium without an end date, so one that joins during the trial run is
not touched either.

**If something is wrong for a real restaurant,** do step 4 at once. That is the whole way back: everyone has everything again.

## 3. The checklist

Use a laptop for the owner and the super admin (two browsers, or one private window), a phone for the waiter and one for the
guest. **Guests:** an open menu follows within about 20 seconds, but a menu that is opened can show the old answer for up to
15 minutes after the *script* moved the dates. A payment recorded on the Billing page shows at once.

**`trial`**
- [ ] Owner, Billing: Premium, "Trial", the last day two months from now. No banner on the other pages.

**`trial_ending`**
- [ ] Every owner page has a yellow banner, "Your free trial ends on …", with **Go to Billing**. The cross hides it.
- [ ] Billing, **Choose your plan**: choose Basic. It lists what goes away and says Basic starts after the trial, not now.

**`due_soon`**
- [ ] Super admin, Billing, TEST Cafe: **Issue renewal invoice**, Premium monthly, Nu. 1,480.00.
- [ ] Owner: the banner names the invoice and its amount. **View or print**: it fits one A4 page.
- [ ] Super admin: **Record payment**. The end date moves one month on, and the owner's banner is gone after a reload.

**`grace`, then `last_day`**
- [ ] The banner is red: "Pay within 7 days to keep access", and on the last day "Pay today".
- [ ] Nothing else has changed: the waiter takes an order, a guest orders from the phone, the kitchen gets it.

**`expired`**
- [ ] Owner: every page leads to Billing, except Profile. It says when access stopped, and that the menu and records are safe.
- [ ] The waiter's open screen goes to the sign-in page. Signing in says "Your restaurant's subscription has ended. Ask the owner."
- [ ] Guest: "This menu is not available right now."
- [ ] Super admin: issue the renewal and record its payment. The owner, the waiter and the guest have everything back.

**`closed_long`**
- [ ] Super admin, **Issue renewal invoice**: the new period starts today, not where the old one ended.

**`basic`**
- [ ] The owner lands on Tables after signing in. The sidebar has no Orders, Staff, Transactions, Dashboard or Activity, and their
      addresses lead back to Tables.
- [ ] The waiter cannot sign in: "Your restaurant's plan does not include staff accounts."
- [ ] Guest: the menu shows and **Call a waiter** reaches the owner's Tables page. Adding a dish makes "Your picks", with no Send.
- [ ] Owner, Billing, **Upgrade to Premium**: with 15 days left of a 31-day month it is Nu. 484 (1,000 × 15 ÷ 31). The script always
      leaves 15 days; the month is the one that ends on that day, so in a 30-day one it is Nu. 500, in a 28-day one Nu. 536.
- [ ] Get the invoice. Nothing changes yet. Super admin: record the payment. Orders and Staff are back, and the waiter signs in.

**`moved_to_basic`** (first, on `premium`, leave a bill open on T1)
- [ ] The owner's Tables page has **Settle open bills** with that bill, and until when.
- [ ] **Record payment** asks whether all dishes were served, takes the payment and opens the receipt.

**The next morning after 4:00** (leave it on `due_soon` overnight, with the plans still switched on)
- [ ] The minute job issued the renewal by itself. This needs our own details in `lib/plans/company.ts` (TPN, bank account, who
      signs). Without them the Billing page of the super admin says they are missing, and no invoice comes: that is right too.

Leaving the plans on for a night is safe for the others: `check` said that every other restaurant is on Premium without an end
date, and a new one starts that way too. Run `check` once more before you leave it. Then do step 4 in the morning.

**Afterwards**
- [ ] `no_end`: TEST Cafe is like every other restaurant again.
- [ ] Super admin, Activity: the invoices and payments of the day are listed. (The script itself writes nothing there.)

Write down what you saw and the time if a step fails. Its invoices and payments stay in the database for good, but TEST
restaurants are not counted in the totals on the Billing page. Their invoice numbers are real ones, so the first real invoice may
not be number 0001.

E-mails are not part of this: they stay off (`BILLING_EMAILS_ENABLED`) until the new sender address works.
