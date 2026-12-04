# The test restaurant

One restaurant on the **live** server that exists only for testing. After each deploy you run a short checklist on it,
with real phones, before any real restaurant meets the change. It is a restaurant like any other (own owner, kitchen
and bar logins, menu and tables), kept apart by its name: **the business name starts with `TEST`**.

Nothing about it touches real restaurants: its orders, bills and reports belong to it alone. It does appear in the
super-admin lists and counts, which is why the name starts with TEST.

## Setting it up (once)

You do the first three steps yourself, because they create an account and a password. Pick the password and keep it
in your password manager. **Never put the login in the repository, in a chat or in an issue.**

1. **Sign up.** On https://tohzawasho.com/signup create an owner: business name **`TEST Cafe`** (it must start with
   TEST), an email only you read (for example a `+test` address of yours), a phone number, and a password. The form
   asks for a business licence file: any small PDF or image will do.
2. **Approve it.** Sign in as the super-admin, open *Pending registrations* and approve `TEST Cafe`.
3. **Finish the setup.** Sign in as the new owner. The first sign-in asks for the restaurant's details (any values; the
   GST and service charge rates make the totals easy to check, for example 5 and 10).
4. **Fill it with a menu and four tables.** From your Mac, with the owner's email:

   ```bash
   ssh <server> docker exec -i tohzawasho-db psql -U <db user> -d <db name> -v ON_ERROR_STOP=1 \
     -v owner_email='<the test owner email>' < db/ops/seed-test-restaurant.sql
   ```

   It adds *Mains* (kitchen) and *Drinks* (bar), six dishes with sizes, tables **T1 to T4**, and turns the separate bar on.
   It prints each table's QR link (`/t/<token>`, put `https://tohzawasho.com` in front). It refuses anything that is not an
   approved owner whose business name starts with TEST, and changes nothing when it refuses. It is safe to run again: it
   adds only what is missing and overwrites nothing. (It is an operations script in `db/ops/`, not a migration: deploys
   never run it.)
5. **Make the staff logins.** As the owner, open *Staff* and create a **kitchen**, a **bar** and a **waiter** login. Use
   these on other phones. (The bar login is offered only when the server's `app/.env` has `BAR_ROLE_ENABLED=true`. If it
   is not there, create the kitchen and waiter logins and ask before switching the bar role on for everyone.)
6. **Turn the features on.** Customer ordering is switched on by a **super admin**, not by the owner: in the super
   admin dashboard open *Restaurants* and press **Enable ordering** on the TEST restaurant. The owner's *Settings* then
   shows **Ordering from guests' phones** with the Pause button. Leave it on: only you hold this restaurant's QR links.
   **Call a waiter** is the owner's own switch: *Settings*, *Call a waiter*, **Let guests call a waiter**. Leave it on too.
7. **Turn on phone notifications** once on each staff phone (owner, waiter, kitchen, bar): the bell at the top of the
   screen, *Phone notifications*, **Turn on**, then **Test**. A test notification should arrive. On an iPhone this works
   only in the app added to the Home Screen (Share, *Add to Home Screen*); the bell says so in Safari.

Keep five things written down in your password manager: the owner, kitchen, bar and waiter logins, and the four QR
links.

## After every deploy (about 15 minutes)

Use four phones if you can: **owner** (also the laptop), **waiter**, **kitchen** and **customer**. Tick as you go. If a
step fails, note what you saw and the time, and do not switch a feature on for real restaurants.

**Always**
- [ ] The site loads, `/api/health` says ok, and the owner signs in and lands on the dashboard.
- [ ] Orders screen: the owner sees Tables and Requests (the kitchen and bar phones have their own order screens).
- [ ] Kitchen phone: signs in, shows the *kitchen orders* screen; the bar phone shows the bar's.

**Staff screens (sound, alerts, push)**
- [ ] Laptop: reload the Orders page and touch nothing. A bar says "Sound is off. Tap anywhere to turn it on." One tap
      anywhere and it goes. The bell's *Sound is on* row has **Test**, which plays the chime.
- [ ] Place an order as the owner (a table, one dish). The kitchen phone rings, shows an orange "1 new order" bar, and the
      ticket is outlined. Leave it alone for a minute: it rings again. Tap the ticket: the bar goes.
- [ ] Waiter phone: place an order for a table. The owner's laptop (Tables view) rings for the new order; the waiter's
      own phone does not ring for it.
- [ ] Laptop on the **Dashboard** (not Orders): the waiter places another order. It rings, a card "Table N · New order"
      with **Open** appears in the bottom corner, and the bell shows a count (the sidebar has none). **Open** goes to
      Orders.
- [ ] Turn the kitchen phone's screen off. Place another order: a notification "New order" arrives within a few
      seconds, and tapping it opens the order screen.
- [ ] On an iPhone, the app added to the Home Screen opens full screen, and the bell shows *Phone notifications*.

**Customer ordering**
- [ ] Customer phone: open table T1's QR link. Add a dish (the name is asked once). The list is "Our order".
- [ ] Lock the owner's phone first. Send. It says staff will confirm the table. The owner's phone gets a notification
      "Table 1: First order" within a few seconds; tapping it opens Orders on the **Requests** tab. The laptop's
      *Requests* tab gets a card and rings; **Accept** it. The kitchen gets the ticket (and the bar its drink, if you
      ordered one).
- [ ] Start and Ready on the kitchen phone, dish by dish (each dish has its own Start and Ready); the customer sees Sent, Preparing, Ready. Back on the owner's *Tables* screen the table says "ready to serve"; open its card and tap **Serve all ready** (or pick *Served* on a dish). The kitchen's
      tickets have no Cancel or Sold out, and the owner's Tables screen shows each dish's status as a label you cannot change.
- [ ] Send a second round from the customer phone (no question this time) and take it back with **Undo**.
- [ ] **Pause ordering** on the owner's Requests tab: within about 20 seconds the customer's menu shows "Ordering is
      paused, please ask the owner". **Resume ordering** clears it.
- [ ] **Ordering off:** in the super admin dashboard press **Disable ordering** on the TEST restaurant. On a customer
      phone the menu has no banner about it. Tap + on a dish: the bar says **Your picks** (there is no Send), and the
      list says "This is not an order. Show this list to your waiter." The list is kept on that phone for 6 hours and
      sends nothing. Press **Enable ordering** again when done.
- [ ] Second customer phone (or a private tab): open the same table, **Ask to join**; the first phone gets "wants to join";
      **Allow**; both see the same list.
- [ ] Second customer phone: **Ask to join**, and on the first phone tap **No**. The second phone says "You were not let in"
      (the person who started the order said no) with the name filled in. **Ask to join again** puts a new card on the first phone.
      Then admit the second phone, and on the first phone's *Guests* tab tap **Remove** and confirm: the second phone says
      "You were taken off this table" and can ask to join again the same way.
      On the second phone the question says who started the order ("Pema started this order") and the button says **Ask to join Pema**;
      waiting says "Waiting for Pema to let you in", and a No says "Pema said no".
- [ ] Take payment on the Tables screen and close the table. The customer's phone goes back to the menu. Paid stays off while a dish is not served, and a payment sent anyway is refused with "N items not served yet".
- [ ] Send an order from a second table, start one dish on the kitchen phone, then on the owner's Requests tab tap **Cancel and write off
      unpaid bill** on that table. The box shows the bill and says food is already being made; the red button stays off until you
      type a reason. Confirm. Within a couple of seconds the Tables screen shows the table as Empty, the kitchen phone shows a red
      "cancelled by the owner" notice for the dish (tap **Got it**), and the dish is gone from its columns. It is not in Transactions.

**Call a waiter** (laptop, waiter phone, customer phone; the switch is on, see setup step 6)
- [ ] Customer phone: open table T2's QR link. **Call waiter** sits at the right end of the Food / Drinks row (on a
      menu with only food or only drinks, under the header). Tap it: a popup opens in the middle of the screen, the
      menu behind it dimmed and not tappable, asking "Call a waiter?" with **Call a waiter** and **Not now** (**Not
      now**, a tap on the dimmed menu and Escape all close it). After **Call a waiter** it says "A waiter has been
      called" with **OK** and **Cancel call**. **OK** closes it and the button says **Waiter called**; tapping the
      button again shows the popup with **Cancel call**.
- [ ] Scroll down the menu and back up a little: the button comes back with the Food / Drinks row, still saying
      **Waiter called**.
- [ ] The laptop and the waiter phone ring (a different sound from an order), and the Orders page shows the call at the
      top: "Table 2, Calling a waiter", with one button, **Done**. A locked waiter phone gets "Table 2: Calling a
      waiter".
- [ ] **Done**: the call leaves both staff screens, and the customer's button goes back to **Call waiter**. Call again
      at once: it goes through (no wait after Done). **Done** it.
- [ ] Call, then **Cancel call**, then call again at once: "Please wait a moment before calling again." About 20 seconds
      later it goes through.
- [ ] Second customer phone (or a private tab) on T2 while the call is open: **Call** puts it on the same call. Staff see
      one call. **Cancel** on the first phone: staff still see the call and the second phone still shows it. **Cancel**
      on the second phone: the call is gone from the staff screens.
- [ ] **Ordering off** (super admin, **Disable ordering**): add a dish and open **Your picks**. A **Call a waiter**
      button sits under the list, and calls the same way. Cancel from the menu's button, then tap Call in Your picks at
      once: "Please wait a moment…" shows **in Your picks**, under its button (from the menu's popup, it shows in the
      popup). Press **Enable ordering** again when done.
- [ ] With a call open, switch **Let guests call a waiter** off in Settings: the call leaves the staff screens, the phone
      says "This call has ended.", and within about 20 seconds the button is gone. Switch it back on.

**When a change touches something specific, also**
- *Bulk groups:* order the same dish from two tables, a few minutes apart, and leave both unstarted (and one other dish from
  one of them). On the kitchen phone *New* shows the shared dish as one **Bulk** card ("5 × Pork Momo, T1 ×2, T2 ×3") with
  **Start all 5**, however far apart the orders came, and the other dish as its own row, oldest first. **Start all** moves the
  group to *Preparing* with one **Ready, all 5**; the other dish has its own **Start** and, in *Preparing*, its own **Ready**
  under its table. Order the same dish again after Start: it is a new group. A single order of one dish is never a group.
- *Staff or roles:* sign in as each of owner, kitchen, bar and waiter and check each sees only its own screens.
- *Sound, push or calls,* on an Android phone (Chrome) and an iPhone (the Home Screen app):
  - with the iPhone's ringer switch on silent, does the chime still play on the open Orders page?
  - put the customer's phone in airplane mode just after tapping **Call**, then back on: it shows the same call, not a
    second one;
  - open the menu in two tabs on one phone, call in one, reload both: both show the call, and **Cancel** works in
    either;
  - leave a call unanswered for 20 minutes: the phone's button says **No answer yet**, and its popup says "Nobody has answered yet. Call again, or wave to the
    staff." with **Call again**;
  - a table with an order nobody has started and an open call: **Cancel order** on the Requests tab closes the table and
    ends the call too.
- *Money, bills, receipts, analytics:* take a payment, open Transactions and the receipt, and check the analytics
  dashboard counts only the real payment.
- *Anything about the idle lock or sessions:* leave a table idle past the limit (set *session idle minutes* low in the
  database for this restaurant only), then **Add** from the customer phone: it asks the owner to reopen the table.

## Keeping it tidy

- Close the tables when you finish (the Requests tab, *Stop phone orders*, or *Cancel order*).
- The test restaurant's payments are real rows for it alone. They do not affect any other restaurant's reports.
- If its data gets messy, run the seed script again (it adds what is missing), or archive tables from the Tables screen.
- If a login is ever lost, reset the password the normal way (the *Forgot password* link); do not edit the database.
