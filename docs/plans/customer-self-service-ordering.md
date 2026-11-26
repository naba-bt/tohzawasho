# Plan: customer self-service ordering, kitchen/bar routing, sold-out labels and bulk consolidation

Status: **proposal for review, revision 10 (revision 8 was merged in PR #27; revision 9 recorded the owner's decisions of 2026-11-16; revision 10 answers the reviews of revision 9). This document contains no code.**
Base: `development` at `ded9a62` (line references are to that commit, except where F18 and section 14.9 cite the later merge `f0a6f37`).
Reviewers: Hemanthlepcha, dnamgyal00, KezangLoday. Decisions are in section 17, the owner's answers are in Appendix C, and Appendix D shows how every review point was handled.

> **Decision of 2026-11-23 (owner, independent tables per phone; PR #93):** a phone can hold a place at **several tables**, each with its own table-specific cookie (`tzs_table_<tableId>`). Scanning a different table starts a fresh view: the previous table's guest/captain identity and cart do not carry over. Returning to the same active table restores that table's order. **The old party's session, guests and orders are untouched.** The owner's **Orders → Tables** ordering list is where the owner sees who holds which table, using guest numbers and the captain indicator. The former one-browser/one-table restriction is removed; admission and ordering checks still apply independently at every table.
>
> **2026-11-25 (owner decision on audit F19, issue #131):** a phone with no place at the table it scans is told, before it gives a name, when it already has an order at another table of the same restaurant ("You already have an order at Table 1 (being prepared). Ordering here starts a separate bill.", with a link to that table). Notice only: nothing is blocked, and there is no owner signal. It lists a table only when its first order was sent (or is waiting for the owner) and its tab is unpaid, or the table went idle in the last 6 hours over an unpaid tab; never a draft that sent nothing, a test session, a blocked phone, a phone that is at the table on screen, or another restaurant. Cookies are per browser, so a second browser or a private window is not recognised (T18).
>
> **Decision of 2026-11-20 (owner):** the customer's "Ask for the bill" feature (8.1, 9.1 blue card, the bill alarm and push) was removed. Guests walk to the counter and pay. `table_sessions.bill_requested_at` and the 030 triggers stay in the database (expand-only); nothing sets them.
>
> **Decision of 2026-11-21 (owner, the station queue is by dish):** a cook starts **dishes, not tables**, so the kitchen and bar screens are **first come first served by dish**, not a card per table. **New** is a row per dish, oldest first (the same dish of one table is one row with a count) with its own **Start**. When **two or more tables** order the same dish, size and note inside one collection window (the batch the line was placed in, the Bulk orders setting) they show as one **Bulk** card, "5 × Pork Momo, T1 ×2, T2 ×3", with one **Start all**; a dish from one table is never bulk, and with the window off nothing is. **Preparing** shows Bulk cards (one **Ready, all 5**) and a card per table whose dishes each have their own **Ready**; **Ready** is a card per table. The separate **Prep list tab, Start batch, Mark all ready and Send now are gone**: grouping is a view of the same lines (never a delay), and a press moves exactly the lines its card shows (10-second Undo as before). (Superseded by the "bulk without a time window" note above: the window and its setting are gone.)
>
> **Decision of 2026-11-21 (owner, stations):** the kitchen and bar screens have **no Cancel and no Sold out** (the owner cancels a dish from the Tables screen's Edit and marks a dish sold out in Menu Setup), and the owner's **Tables screen only shows** each dish's status: statuses are changed on the stations (the waiter's Mark served stays, and the owner serves from To serve).
>
> **Decision of 2026-11-23 (owner, whose order am I joining):** a phone that finds the table already has an order is told **who started it**, by the name that person gave: "Table 1 already has an order. Pema started this order", the button says **Ask to join Pema**, and the waiting and declined screens say "Waiting for Pema to let you in" and "Pema said no". The name comes with the "already has an order" answer (to a phone that has typed its own name and tried to start an order) and in the phone's own visitor view; a browser that only scanned the QR still sees nothing. A No is put on **the person who said it** (their recorded name), never on whoever is captain now: if the owner later gives the table to someone else, an old No reads "The person who started this order said no". Staff screens still never show customers' names. The name is gone when the session closes, like every name.
>
> **Decision of 2026-11-21 (owner, bulk without a time window):** a **Bulk card no longer depends on a collection window**. In **New**, the same dish, size and note still waiting from **two or more tables** is one Bulk card whenever the orders came (a card sits where its oldest order would, so first come first served holds); it ends when someone presses Start, and a later order starts a new group. In **Preparing**, dishes of the same kind started **in the same press** (within 5 seconds) stay one group with one Ready; a press a while later is its own group. The **Bulk orders setting is removed** from Settings, the screens no longer ring a second bell when a window closes and the "A batch is ready" push is no longer sent. The batch tables, trigger and tick stay in the database, unused (a restaurant that had a window set keeps writing batches nobody reads; a later contract migration can drop them).
>
> **Decision of 2026-11-21 (owner, the Orders page):** the owner's Orders page has only **Tables** and **Requests** (the **Stations and To serve tabs are removed**; kitchen and bar logins keep their own screens, laid out by dish as below). Status is changed **on the table card**: each dish has a status dropdown where the owner picks any of Not started, Preparing, Ready, Served (a 10-second Undo after each change), and **Serve all ready** serves every ready dish of the table in one tap. The card's header says what needs doing ("2 ready to serve", "1 not started", "All served, ready to pay"), tables with something ready come first and are outlined in green, dishes inside a card are ready first and served last, and the totals fold into one line. This replaces the read-only status and Serve-in-Ready-column decisions made earlier the same day. The practice table, which is hidden from the Tables list, now ends at Ready.
>
> **Decision of 2026-11-21 (owner, reset):** **Reset wipes the table's orders.** Every dish on the table's open tab is cancelled, so the kitchen, the bar and the Tables screen clear at once, and the tab is written off at Nu. 0 (never revenue). Close still leaves the bill to be paid.
>
> **Decision of 2026-11-21 (owner):** a **No on a join request no longer locks that phone out** of the session (7.3). A captain can say No by mistake, so the friend's phone is told ("You were not let in": the person who started the order said no, or the restaurant did, or nobody answered in time) and can **Ask to join again** at once; each ask is a new request, still limited to 1 open per phone, 3 open per table and 5 per table per 10 minutes. **Removing someone who was let in** (the Guests tab or the owner's Remove) works the same way: the phone is taken off the table, told "You were taken off this table", and may ask to join again; the captain or owner answers as for anyone, and the same limits apply. Only the owner's "Give the table to this phone" still shuts the old captain's phone out of that session. After a No or a removal a phone may also start a table of its own elsewhere.

### What changed in revision 10

Hemanthlepcha's and dnamgyal00's reviews of revision 9 (Appendix D, "Revision 10"). They accepted the owner's decisions (no invite link, no match phrase) and found places where the new draft rules contradicted each other or the privacy promise. Nothing about the owner's decisions changes.

| Area | Revision 9 | Revision 10 (this file) |
|---|---|---|
| A name before joining | The "already has an order from Karma" screen showed the captain's name to anyone who scanned and tapped Add | **No name before admission.** The screen says only "Table 5 already has an order"; the waiting message names nobody. Names reach members only (7.2, 7.3, 8.1, 8.3, T24) |
| Telling members apart without names | Staff saw "Guest 1", "Guest 2" but the customers did not know their own number | **Every phone shows "You are Guest 2"** (a join-order number, not personal data), so the owner can ask at the table "who is Guest 2?" (7.3, 8.1, 9.1, 14.3, D35) |
| A join while the first order waits | The list was locked, yet an allowed join merged dishes into it | **The merge waits until the owner has accepted the order or the request has expired**, so the content the owner is deciding on never changes (7.2, 7.3, E94, S47, S50) |
| Names and expiry | Names were deleted when a session closed, but expiry is computed on read and closed by the scheduler, so names could outlive an expired session and block a new draft | **Expiry is enforced where it is read**: customer endpoints return no names for an expired session; the Add endpoint first closes an expired session (clearing names in the same transaction) before it starts a draft; a late scheduler tick changes nothing (7.4, 14.3, E101, S45, S51) |
| Session states | 7.8 rejected a session that is "not open", which would reject every draft and every awaiting member | **"Live (draft, awaiting staff or open) and not expired"** (7.8) |
| Draft vs "empty" timeout | The 10/30-minute empty timeout ("every mode") also fitted every fresh draft | **It applies to open sessions only.** A draft follows the draft rules (30 minutes without activity, 60 in total) (7.4, E82, S35, S46) |
| Squatter recovery | The owner had to tap Allow and then Assign captain | **One tap, "Give the table to this phone"**, on the join card: it makes that phone the captain, removes the squatter's captain role and blocks the squatter's browser (7.3, 7.5, 9.1, T17, E92, E102, S52) |
| A mistaken Decline | The whole list was deleted after the 10-second undo | The dishes (never names) **stay in the captain's own My list on that phone**, so a misclick does not cost the group its list (7.2, E97) |
| T23 wording | "At worst one unwanted order" | **Said plainly:** once a remote captain is accepted, it and anyone it admits can keep ordering without approval until the owner removes them, within the per-table caps and the large-order hold. The 2-minute undo, "Nobody at this table?" and Reset are the owner's tools (T23, E103, S52) |
| Estimate | 35 to 39 days; 29 to 33 core | **Unchanged** (guest labels and the expiry-close step add about half a day to 5a, inside the stated range) |


### What changed in revision 9

The owner's decisions of 2026-11-16 (Appendix C), after walking through the flow with the team. They change how a group orders, so **the reviewers are asked to confirm them** (Appendix D, "Revision 9").

| Area | Revision 8 | Revision 9 (this file) |
|---|---|---|
| How a group orders | The first Send of a new table asked the owner; the accepted phone became the captain; friends joined afterwards | **A shared draft first, one staff check at the first Send.** The first phone to add a dish at a table with no session starts a **draft** (nothing in it reaches staff or a station) and becomes the captain. Friends scan, ask to join, and the captain taps **Allow**; their dishes go into Our order. The **captain sends the first order once**, and that is the only staff check. Later rounds need no approval (7.1 to 7.4, D31) |
| Match phrase | Three phrases on the owner's card; the owner tapped the one the phone showed (D27) | **Removed.** The owner looks at the table and taps Accept or Decline on a card that shows the table, the dishes and the total. The remaining risk is written down (T23, D31) |
| Invite link or QR | The captain shared a link for 30 minutes | **Removed.** Friends join by scanning the table QR and the captain's Allow. The invite token, its URL handling, T22 and S37 are gone (7.3, 7.7, D33) |
| Names | Optional, Skip gave "Guest 2", copied onto order lines | **Required, asked once** when a phone starts or joins the list; kept in one place only (`table_session_devices.nickname`); **never shown to the owner, kitchen, bar or waiter**; **deleted when the table closes**; not remembered on the phone (8.3, 14.3, T24, D32, S44, S45) |
| Undo | 5 seconds | **10 seconds** (a setting, 5 to 15) for the customer's undo after Send, the owner's Decline undo and staff actions; a station's Start waits for the undo time (8.2, 9.2, D34) |
| Estimate | 35 to 39 days in full; 29 to 33 for the core | **Unchanged.** Phase 5a gains a draft state and name clearing and loses the invite link and the match phrase (section 16) |

### What changed in revision 8

Hemanthlepcha's and dnamgyal00's reviews of revisions 6 and 7 (Appendix D lists each point). Most of it is about what happens when a deploy has to be rolled back.

| Area | Revision 7 | Revision 8 (this file) |
|---|---|---|
| Order lines after go-live | Release 3 switched reads to the rows **and** stopped writing JSON, so a rollback to release 2 would read stale JSON | **Keep writing both while reads switch**, and stop JSON writes only once the rollback target also reads the rows (14.9). The compatibility test (S42) now runs the previous version against data the new version created and edited |
| The `bar` role and `written_off` | Classified "expand, safe", assuming the old app fails closed | **Wrong**: the current `completePayment` and `recordPayment` have no role check and reject only `completed`, so a written-off order could become completed and a `bar` user is not universally denied. **Schema first, activation later**: a compatibility release (new **phase 2a**) guards every mutation by role and payment state; `bar` users and `written_off` are created only once it is the rollback target (14.9, F18, D30) |
| Existing weakness found | Not in the plan | **F18**: today a kitchen or waiter login can complete or record a payment. Phase 2a fixes it for everyone; S14 would fail on today's code |
| Match phrase | Staff compare a phrase on the card with the phone, which nothing forced | **The card shows three phrases and the owner taps the one seen on the phone.** Still one tap, and the match becomes mandatory. The "one tap" cost wording is corrected and the pilot measures the whole time to accept (7.2, 7.5, D27) |
| Request expiry | 3 minutes | **5 minutes**, to allow for walking to a table |
| Undo and consumed list rows | Not specified | **The 5-second Undo returns the rows to Our order** with a version bump; cancelling a single sent line does not (8.2, 14.3, E88, S43) |
| Client IP test | S24 checked forged headers | S24 also checks the **real client address, IPv4 and IPv6, through Docker's published ports** (a gateway address for everyone would make the IP backstop throttle the whole restaurant), and condition (c) now says **no other container may join the shared `tohzawasho` network** (14.8, D21) |
| Estimate | 34 to 37 days in full; 28 to 31 for the core | **35 to 39 days in full (about 7 to 8 weeks); 29 to 33 for the core (about 6 to 7 weeks)**, because of phase 2a (section 16) |

### What changed in revision 7

Two points from reviewing the deploy pipeline (PR #28, merged as `f0a6f37`), which changes how this plan's migrations and client IP handling must work.

| Area | Revision 6 | Revision 7 (this file) |
|---|---|---|
| Migrations | Assumed any migration could ship in one step | **Expand, then contract** (section 14.9, D29): `deploy.sh` runs forward-only migrations while the old app is still running, and a rollback restores the app, not the schema. Every migration in the plan is classified; the order-lines change is one step **before** go-live and a four-release sequence **after** it; a CI compatibility check (S42) guards the rule |
| Client IP | Proposed a custom `X-Real-IP` header set by our proxy | The merged Caddy setup (no published app port, plain `reverse_proxy`) means the first `X-Forwarded-For` entry should already be trustworthy. **Documented default, untested**: S24 must confirm it on the real stack. The conditions that keep it true are written down, and a CDN later means re-running S24 (14.8, D21, T20) |

### What changed in revision 6

dnamgyal00's re-review of revision 5 (Appendix D lists each point).

| Area | Revision 5 | Revision 6 (this file) |
|---|---|---|
| Importer line ids | "Use the existing `line_id` as the row id", which is not a UUID and is sometimes missing | **Every imported line gets a fresh UUID**, the old id is kept in `legacy_line_id`, missing ids are handled, and the importer test checks totals **and line counts** with a `line-...` id, a missing id and identical lines (14.2, 14.8, D28, S31) |
| Which phone is accepted | Accept showed "Table 5, occupied", so a remote browser asking for the same table could be accepted by mistake | **Every request has its own match phrase** shown on the requester's screen and on the owner's card; staff compare them before Accept; one tap approves one request, with no "accept all"; the same rule for joins and resumes (7.5, D27, S38) |
| Shared list sent twice | Two members could send the same list at once | A send **names the reviewed rows and versions and consumes them once**; a second send gets "Already sent"; later edits are not included (8.2, 14.3, E78, S39) |
| Who added a line | Only a display name and the sender were kept | **`added_by_device_id`** on every line; cancel rights follow it, and pruning devices never deletes billed lines (8.2, 14.2, S40) |
| Resume | Accept reopened the table for every former member | Accept reauthorizes **only the requesting phone**; the others join again (7.4, E86, S41) |
| Outbox lease | A slow worker could outlive its one-minute lease; S36 promised "never twice" | Small batches (20), a 10-second send timeout, a 2-minute lease, completion conditioned on the claim generation, and an honest **at-least-once** promise (14.8, S36) |
| Join flowchart | An allowed join went straight to the kitchen | It returns to **reviewing Our order**, then Send (7.2) |

### What changed in revision 5

Smaller points from Hemanthlepcha's follow-up and KezangLoday's re-review (Appendix D lists each).

| Area | Revision 4 | Revision 5 (this file) |
|---|---|---|
| Outbox worker | Claimed rows with `FOR UPDATE SKIP LOCKED`, sent, then marked them sent, which could hold a row lock during the push call | A **lease**: one short statement claims rows by moving `next_attempt_at` forward, the send happens **outside any transaction**, then the row is marked sent. The tick uses `pg_try_advisory_xact_lock` only for the short claim step (section 14.8, S36) |
| Estimate | "5 to 6 weeks" with no scope | **About 7 weeks for everything (34 to 37 days); 5 to 6 weeks (28 to 31 days) for the core without location mode 5b and push 8b** (section 16) |
| Joining a table | Described two ways (Send in the flowchart, Add in the text) | **Tapping Send is the one trigger.** After the captain allows, the friend's My list merges into Our order and nothing is sent automatically (7.3, 8.1, E69, E83) |
| Invite link | A secret in a URL, against T9 | Swapped for a cookie and the URL stripped on arrival, `Referrer-Policy: no-referrer`, token kept out of logs, and it **expires after 30 minutes** with a new one on demand (7.7, T9, T22) |
| Decline | Blocked that browser for the day at once | A **5-second Undo on Decline** (7.2, E72) |
| Waiting screen | Plain "Staff will confirm" text | Shows the **table number large** and "Show this screen to any staff member" (8.1) |
| Decisions | D20 to D26 proposed | **KezangLoday agrees with D20 to D26** (section 17) |

### What changed in revision 4

Hemanthlepcha's review of revision 3 found three weak spots; all three are fixed (Appendix D lists each).

| Area | Revision 3 | Revision 4 (this file) |
|---|---|---|
| Resuming after an idle lock | A former member resumed silently within 6 hours, so someone at home could add to an old tab | **Resume is a request that needs one owner tap** (kind `resume`, sections 7.4 and 7.5). No silent recovery |
| Request flood | A cap of 10 new tables per 10 minutes per restaurant, which a cookie-less script could use up so every real table was refused | The cap is **per table** (5 requests per 10 minutes); repeat requests merge into **one card**; the request alarm repeats at most 3 times per card; a restaurant-wide flood raises **one notice**, never a block. The remaining risk is listed in T5 and E71 |
| "Empty" sessions | Only location mode had an empty timeout, and staff-accept sessions were wrongly called "never empty" | **"Empty" means no non-cancelled lines, in every mode**, with its own expiry (10 minutes without activity, 30 in total). The empty tab is closed at Nu. 0 |

### What changed in revision 3

| Area | Revision 2 | Revision 3 |
|---|---|---|
| How a table starts ordering | Automatic by location only; the first phone becomes captain | **A per-restaurant setting** (section 7.1): staff accept the first order of a new table (**default**), automatic by location (opt-in), or pay first (later, needs a way to confirm payment) |
| What location means | Required, treated as proof that someone is at the table | **An optional hint, and weak**: it is a claim made by the browser and anyone can forge it. It is needed only in the location mode, and the threat model now says so (T19) |
| Who can send | Captain only; a guest could take over after 30 seconds | Staff-accept mode: anyone admitted to the table can send, every line shows who added it. Location mode: captain only, and a takeover needs approval (never automatic) |
| Joining a table | By location | The captain's **invite link or QR**, or an **Allow** tap on the captain's phone |
| Restaurant Wi-Fi match | Optional extra | **Removed from the first release.** IP addresses are used only from a trusted proxy (section 14.8) |
| Check-ins per IP | 20 per hour | **Dropped.** Limits are per business, table, session and device (section 7.10) |
| Timers and the basket | 10-minute empty timeout; basket lost when the session closed | Basket edits count as activity, a hard cap of 30 minutes, and an unsent basket is kept for 30 minutes |
| Large orders | More than 15 lines | Lines **or** total quantity **or** value (section 7.10) |
| Owner requests | OK or No with no expiry | **One request mechanism** with a 3-minute expiry, bound to the exact order, late answers rejected, first answer wins (section 7.5) |
| Scheduler and notifications | Decisions from timestamps only | A **named scheduler**, a **notification outbox**, push described as best effort; **sound and alarm ship before push** (sections 10 and 14.8) |
| Order-line SQL | Sketch | `business_id` on lines, request-id scopes for customers and staff, generated subtotal (section 14) |
| Cutover | A write freeze was assumed to mean no unpaid orders | **Drain unpaid tabs before export; a preflight check stops the cutover** (section 16) |
| Waiter | Optional, "unchanged" | Optional, unchanged, **including moving a table** (section 5) |
| Estimate | 4 to 5 weeks | **5 to 6 weeks** (reviewers called the earlier number tight); fixes for existing bugs ship first (section 16) |

Earlier history, for orientation: revision 2 replaced a staff-opened table session and join code (revision 1) with location check-in, a shared basket and a captain, removed the cashier role, and made consolidation a 5-minute notify-only window.

---

## 0. How to read this

| If you want to... | Read |
|---|---|
| Understand the whole idea in two minutes | section 1 |
| Check what the code does today | section 3 |
| Check the security design | sections 6 and 7 |
| See the customer and staff screens as flows | sections 8, 9 and 10 |
| See sold out, kitchen and bar routing, and consolidation | sections 11, 12 and 13 |
| See the database, API, scheduler and cutover changes | section 14 |
| See what can go wrong | section 15 |
| Decide what we build first | section 16 |
| Answer the open questions | section 17 |
| See how we will test it | section 19 |
| See how each review comment was handled | Appendix D |

**What I need from the review of revision 10:** (a) do the changes in the revision 10 table above close every point of your reviews of revision 9 (Appendix D, "Revision 10"), (b) is D35 acceptable, (c) anything missing from the new edge cases (E99 to E103) and tests (S49 to S52), (d) is T23 now described accurately.

---

## 1. Summary

Four requirements, one security concern.

1. **Customer self-service ordering.** Customers scan the table QR code, add items and send the order themselves. Nobody has to take orders by hand.
2. **Sold-out labels.** An unavailable item is shown to customers as **Sold out**, clearly, and cannot be ordered.
3. **Bulk consolidation.** Orders from different tables inside a 5-minute window are combined into one prep list, and the kitchen is notified.
4. **Kitchen and bar split.** Drinks go to the bar, food goes to the kitchen. Restaurants without a separate bar send everything to the kitchen.
5. **Security.** Only people actually at a table may order from it. An old scan, a shared link or a remote person must not be able to order.

The design in one paragraph: the public QR link only ever **shows the menu**. Anyone can browse. The first person to add a dish at a table starts a **shared list** for that table and becomes the **captain**; friends scan the same QR, ask to join, and the captain taps **Allow**. Everyone adds dishes to **one list** where each dish shows who added it (a name is asked once, is seen only by the people at that table and is **deleted when the table closes**; staff never see names). When the group has decided, the **captain sends the first order once**. **How that first order is checked is a setting per restaurant.** The default is **staff accept**: it reaches the owner as one card ("Table 5 wants to order, 4 dishes, Nu. 640") and **one tap on Accept** opens the table and sends the order. The owner can see whether people are sitting at the table, so that tap is the proof of presence which no phone signal can give. After that the table runs itself: anyone admitted can send more rounds with no staff tap (a setting). Restaurants that prefer no staff tap can choose **automatic by location**, which is honest about its limits: location is a claim made by the browser, so it discourages ordinary misuse but cannot prove presence. A third mode, **pay first**, is reserved for cafes and fast food once a way to confirm payment exists. Paying, an owner action or 2 idle hours ends the table. Each order line is tagged **kitchen** or **bar** when it is placed, and a **batch** groups the lines placed in a 5-minute window so the kitchen sees one combined prep list. Everything is **per restaurant, configurable, and off by default**, so existing restaurants see no change until the owner turns it on.

What this plan changes in the existing system:
- the `waiter` role is **kept** as an optional role and its behaviour does not change (it appears on about 121 lines in 30 files by Hemanthlepcha's count, so removing it would have been the largest part of the work); a new `bar` role is added; there is no cashier,
- order lines move from a JSON column into their own table (recommended, section 14.2),
- customers get public, cookie-authenticated endpoints; every one of them must authenticate itself, because `/api/*` bypasses the proxy,
- staff screens get sound and an alarm that repeats until someone acknowledges a new order first, then push notifications and an installable app mode,
- a scheduler and a notification outbox are added so minute-scale work (batch close, reminders, expiry) does not depend on a request arriving.

---

## 2. Scope, assumptions, glossary

### In scope
Customer ordering through the QR code; how a table starts ordering (staff accept, automatic by location, pay first reserved) and table sessions; the shared list and captain; sold-out handling; kitchen/bar routing; bulk consolidation; the staff screens needed to run all of that; the role changes; push notifications; the database changes; tests and a rollout plan.

### Not in scope (for now)
Online payment (payment stays at the counter, recorded by the owner); delivery or take-away flows; kitchen printers; loyalty or customer accounts; multiple languages; set-menu or combo items that span stations; table reservations.

### Assumptions
- **No flow depends on a waiter, and there is no cashier.** Staff accounts are: owner, kitchen, bar (optional), and waiter (optional, kept as it is today).
- The owner is at or near the counter during service, handles bills and closes tables.
- The production site is still on Supabase. All of this is built on `development` (plain Postgres). Nothing here reaches production before the cutover.
- Customers are anonymous. We collect no phone numbers or other personal data. A first name or nickname is asked **once** for the shared list; it is shown only to the people at that table and is **deleted when the table closes** (section 8.3). It is the only text a customer types about themselves.
- The restaurant has a staff device (phone or tablet) for the owner, and one for each station, open during service.
- The server runs as one long-lived Node process on a VPS behind a reverse proxy that we control, with a timer that can call it every minute (section 14.8).

### Glossary

| Term | Meaning |
|---|---|
| **Table** | A physical table with a QR sticker. Row in `restaurant_tables`. |
| **Tab** | The open `orders` row of a table. Today at most one per table (unique index), completed by payment. |
| **Start mode** | The per-restaurant setting for how a new table starts ordering: staff accept (default), automatic by location, or pay first (reserved). Section 7.1. |
| **Request** | A question to the owner (or the captain): a table wants to order, a join, a large order, and so on. It expires after 5 minutes. Section 7.5. |
| **Check-in** | Location mode only: the location check that lets a phone start or join a table. Repeated at every send. |
| **Table session** | The period during which people at a table may order. One live session per table, in one of four states: a **draft**, **awaiting staff**, **open** or **closed** (section 7.4). |
| **Draft** | A table's shared list before staff have confirmed the first order. It is a server record, but nothing in it is visible to staff or the stations. |
| **Device / member** | One browser on one phone inside a session. (A different browser on the same phone is a different device, section 7.7.) Once admitted it is a member. |
| **Captain** | The first member: the phone that starts the draft (in location mode, the first phone to check in). Admits and removes people and **sends the first order**; it is also the only sender after that if the setting says so. In the screens we say "You started the order for Table 5", not "captain". |
| **Guest** | Any other member. Adds items and sees everything; can send unless the setting says only the captain sends. |
| **My list / Our order** | My list is the private list on one phone before it has been allowed into a table's shared list. Our order is the shared list of dishes not yet sent; each dish shows who added it. |
| **Submission** | One "Place order" press. A submission adds lines to the table's tab. |
| **Line** | One item and size with a quantity, inside a tab. |
| **Station** | `kitchen` or `bar`. Where a line is prepared. |
| **Batch** | A group of lines placed in the same 5-minute window for the same station. |

---

## 3. What the code does today (facts, with references)

| # | Fact | Where |
|---|---|---|
| F1 | Ordering is staff-only. `createOrder`, `updateOrder`, `updateItemStatus` find the business from the **staff** session. The customer page is read-only. | `lib/actions/order/actions.ts` L345, L430, L817; `app/t/[token]/client.tsx` |
| F2 | One open order per table, enforced by a unique partial index. Payment completes it (`payments` is unique per order). | `db/local/001_schema.sql` L193 |
| F3 | Order lines are a **JSON array** in `orders.items`: `line_id`, ids, snapshot name and price, quantity, `status`. No per-line note, no `ready_at`, no station. | `lib/types/order.ts` L7 to L19 |
| F4 | Line status flow `pending, preparing, ready, served`. Kitchen may only set preparing or ready. A waiter may only set served, and only after ready. Owner may set anything. | `actions.ts` L901 to L925 |
| F5 | Roles: `super-admin`, `restaurant-owner`, `waiter`, `kitchen`. `waiter` appears on about 121 lines in 30 files (Hemanthlepcha's count; the first count was 99 in 22). | `db/local/001_schema.sql` L24; proxy, employee screens, status dropdown, payments, analytics |
| F6 | Waiter and kitchen can only reach the order page. Kitchen cannot open receipts. | `proxy.ts` L122 to L185 |
| F7 | Availability: `menu_items.is_available`. The customer card already shows a "Currently Unavailable" overlay and blocks the tap. Owners toggle it in Menu Setup. | `MenuItemCard.tsx` L128 to L133; `client.tsx` L69; `categoryCard.tsx` |
| F8 | **The server does not check availability when an order is placed.** Only the staff search hides unavailable items. | `buildOrderItems`, `actions.ts` L971 |
| F9 | The public menu page is cached for **900 seconds**, so an availability change can take up to 15 minutes to show. | `app/t/[token]/page.tsx` L10 |
| F10 | `createOrder` accepts `gst_rate` and `service_charge_rate` **from the client**. | `CreateOrderDTO`, `lib/types/order.ts` L50 |
| F11 | No transactions and no row locks anywhere in `lib/`. Status changes read the JSON array, change one entry and write it back, so two simultaneous updates can overwrite each other. | `updateItemStatus`; `grep FOR UPDATE lib` finds nothing |
| F12 | Realtime: a Postgres trigger sends ids only; one `LISTEN` connection per server process; the SSE stream is **per business**, not per table or station. | `db/local/005_order_notify.sql`; `lib/realtime/orderChanges.ts` |
| F13 | Rate limiting exists for sign-in, with a fixed list of kinds in a CHECK constraint. | `lib/auth/rate-limit.ts`; `db/local/010_auth_attempts.sql` |
| F14 | Categories have no "kitchen or bar" field. Menu templates are classified `food` or `beverage` in code. | `lib/data/menu-templates.ts` L1052 |
| F15 | `/api/*` bypasses the proxy: unauthenticated `/api/*` requests are passed through, so every API handler must authenticate and authorize its callers itself. | `proxy.ts` L90 to L95 |
| F16 | About 10 files read the order-line shape: `lib/types/order.ts`, order actions, payment actions, analytics actions, the receipt page, `OrderSummary`, `PaymentDialog`, `TableGridView`, `AddOrderPanel`, `order-client`. | grep for `OrderItemDetail` and `.items` on orders |
| F17 | The business has no stored location and no stored network information. The page is served over HTTPS in production, which browsers require for location. | `business_information` has no coordinates; deployment plan |
| F18 | **Payment actions have no role check and look only for `completed`.** `completePayment` finds the business through `getCurrentUserContext()`, which resolves a business for any role, rejects only an order that is already `completed`, and is reachable by POST at `/api/order/complete-payment` (the UI does not use it). `recordPayment` has the same two gaps and is what the payment dialog calls. So today a kitchen or waiter login can complete a payment, and an order in any other state (such as the planned `written_off`) could be completed. | `lib/actions/order/actions.ts` L762; `lib/actions/payment/actions.ts` L93; `app/api/order/complete-payment/route.ts` (all at `f0a6f37`) |

Three of these are existing weaknesses that this feature would make worse, so they are part of the plan: **F8** (no availability check on the server), **F11** (lost updates when two people change the same order) and **F18** (payment actions with no role check that accept any state but `completed`).

---

## 4. Design principles

1. **The server never trusts the browser.** Prices, tax rates, business, table and station always come from the database or the session. The browser sends only item id, size id, quantity and a note.
2. **Viewing is public, ordering needs a table that a person admitted.** The QR link and the legacy `/menu/<business>/<table>` link only ever show the menu. In the default mode a staff tap opens the table; in location mode a location claim does.
3. **Nothing reaches the kitchen from a stranger.** A new table needs staff to accept it (default); later orders come only from admitted members. A phone that is not admitted can build a private list and nothing else.
4. **One human check where proof is needed, automatic after that.** The first order of a table gets one tap (Accept) from the owner, who can see whether people are sitting there; after that the table runs itself.
5. **We never rely on identifying a phone.** A cookie identifies a browser. The design must work when one person appears twice or hops between browsers.
6. **One tab per table stays.** Customers add lines to the table's open order. Bill splitting keeps working as it does today.
7. **Stations are views over lines, not separate orders.** One order, many lines, each line tagged with its station.
8. **Everything is configurable per restaurant and off by default.** A restaurant that changes nothing sees no change.
9. **Staff can always override.** The owner can still place and edit orders (phone orders, guests without a phone).
10. **Fail closed.** If a check cannot be done (database error, unknown role), the answer is "no".
11. **No timers in memory.** Expiry, request answers and batch windows are decided from timestamps in the database, so a restart or a second server instance never loses or duplicates them. A scheduler and an outbox (section 14.8) make sure due work actually runs and notifications are not lost.
12. **Plain words, few buttons.** Customers and owners are not technical and are busy. Section 8.3 and section 9.5 set the rules.
13. **Location is a hint, never proof.** Anything a browser reports can be forged, so no safety rule may rest on location alone.

---

## 5. Roles

Roles: `restaurant-owner`, `kitchen`, `bar` (new), `waiter` (**kept, optional**), `super-admin` (unchanged). There is **no cashier**: the owner closes tables, handles bills and marks items served (decision D2, answered).

The waiter role is **not removed** (decision D17, answered). Customer ordering does not need a waiter, and no flow in this plan depends on one. The role stays for restaurants that still want a person taking orders or serving. A waiter keeps what the role does today and gains nothing new: place or edit an order for a table (staff ordering), **move a table** (the order screen and `switchOrderTable` allow it today, so removing it would break "unchanged", decision D25) and mark ready lines served. Waiters cannot answer requests, close tables, take payment or change settings. Restaurants that do not use waiters simply have none.

| Action | Owner | Waiter (optional) | Kitchen | Bar |
|---|---|---|---|---|
| Answer a request: Accept or Decline a table, a join, a large order, location, takeover (section 7.5) | yes | no | no | no |
| Assign a captain, allow a join when the captain is silent | yes | no | no | no |
| Undo a suspicious table ("Nobody at this table") | yes | no | no | no |
| Reset or close a table | yes | no | no | no |
| Move a table | yes | yes (as today) | no | no |
| Close a table that has not paid ("walked out") | yes, with reason | no | no | no |
| Set a line to preparing or ready | yes | no | kitchen lines | bar lines |
| Mark a line served (single, or all ready lines of a table) | yes | yes, ready lines only (as today) | no | no |
| Cancel a line before it is preparing | yes | no | own station, with reason | own station, with reason |
| Mark an item sold out | yes | no | kitchen items (proposed) | bar items (proposed) |
| Reset an item to available | yes | no | no | no |
| Place or edit an order for a table (staff ordering) | yes | yes (as today) | no | no |
| Record payment, print bill | yes | no | no | no |
| Restaurant settings (location, stations, window) | yes | no | no | no |
| Staff accounts | yes | no | no | no |

Existing waiter accounts keep working unchanged, including in the cutover import. Staff ordering by owner or waiter uses the same shared order service and the same checks (sold out, server-side rates, row locking) as customer ordering.

Staff screens by role: the owner sees Tables, Orders, Payments, Settings; a waiter sees the order page as today; kitchen sees only the kitchen queue; bar sees only the bar queue (the proxy rule in `proxy.ts` L142 to L185 is extended for `bar`; waiter rules do not change).

---

## 6. Threat model

Two assumptions:

1. **The QR link is not a secret.** It is printed, photographed and forwarded. Security must come from how a table starts and who is admitted, not from hiding the link.
2. **Anything the browser tells the server can be forged, including its location.** A person can call the check-in endpoint directly with the restaurant's coordinates copied from a map; no phone and no GPS spoofing app is needed. So location is a **hint that discourages ordinary misuse**, not proof that someone is sitting at the table. Only a person in the room (a staff tap) or a payment can prove presence. This is why the default way to start a table is a staff tap (section 7.2).

| ID | Threat | How it happens | Mitigation | Residual risk |
|---|---|---|---|---|
| T1 | **Old scan.** A customer scanned the table yesterday and orders again from home. | Phone still has the page or cookie. | Browsing is open but sending needs an open session. An old scan can at most start a draft, which nothing reaches a station from; sending the first order needs a staff Accept (default mode), so an old scan cannot start a table. An old session ends on payment, owner action, idle expiry (2 hours without orders), the empty timeout or QR replacement, after which the old cookie is useless on its own: a former member who wants to continue after an idle lock sends a **resume request** that the owner answers with one tap (section 7.4), so there is no silent recovery from home. In location mode the location is also checked at every send; that stops honest remote use but can be forged (T19). | A member of a session that is **still open** can keep sending until it ends, even after leaving the restaurant, because a person admitted them. The captain's remove button, the owner's undo and the optional "away" hold (section 7.2) limit this. |
| T2 | **Shared link.** A customer forwards the link; a remote person opens it. | The link has no secret. | The link only shows the menu. A remote person cannot start a table (the first order needs Accept) or join one (needs the captain's Allow). In location mode a forged location is the weak point (T19). | Location mode only discourages remote use. |
| T3 | **Outsider at another table or in the building.** Someone nearby scans table 5's QR (or a photo of it). | The link is public and nothing in the phone tells table 5 from table 6. | Staff accept: the owner sees the table number, the dishes and the total, looks at the table, and taps **Accept** or **Decline**; a decline blocks that browser for the day. An outsider cannot join a real group without the captain's Allow (or the owner's, after 60 seconds). Location mode: nothing reaches the kitchen unless the captain sends it. In every mode the first order of a session has a **2-minute "Nobody at this table?" undo** after it is sent. | An outsider, or a remote person who started the draft first, accepted by a busy owner who did not look at the table (T23); the undo covers the first minutes. In location mode location cannot separate neighbouring tables. |
| T4 | **Fake or swapped sticker.** Someone covers table 5's QR with a link to another site or another table. | Physical access. | Tokens are random (12 hex characters, so they cannot be guessed); the page header always shows restaurant name and table number so a wrong table is obvious; "Replace QR" already exists and now also closes live sessions; staff check stickers daily. | A sticker pointing to a different website cannot be prevented by software. |
| T5 | **Spam or bots.** A script submits many requests or orders. | Public endpoint. | Staff accept: nothing reaches the kitchen without an Accept. Requests are limited **per table**, because the QR token is public and a script can send requests without cookies: 1 open request per device, 3 open per table, 5 per table per 10 minutes (starting a draft counts as one). Requests from one table are grouped on **one card but stay separate rows, each with its own Accept**, the request alarm repeats at most 3 times per card, and a restaurant-wide flood raises one notice offering "Pause customer ordering" rather than blocking everyone. Location mode: a script can supply the restaurant's coordinates, become captain of an empty table and send; the limits, the large-order hold, the first-order caps and the **abuse fallback** (section 7.5) bound the damage but **do not authenticate presence**. Owner kill switch "Pause customer ordering". | **Availability:** a script that knows a table's token can keep **that table** from getting a request through (the per-table cap), and costs the owner a few alarms and one notice; other tables are unaffected. The owner's "Pause customer ordering" and a decline that blocks the browser limit it, and staff ordering still works. In location mode a determined script can also cause a bounded nuisance until staff notice. |
| T6 | **Price or id tampering.** Edited requests change prices or tax. | Browser sends numbers. | The browser sends only ids, quantities and notes. Prices, tax and service charge are read from the database. This also fixes F10 for staff ordering. | None. |
| T7 | **Ordering sold-out items.** A stale page or a script orders an unavailable item. | F8: no server check. | Every submission is validated against live availability; sold-out lines are rejected with a clear message (section 11). | None. |
| T8 | **Double submission.** A retry or double tap creates two orders. | Slow network. | A required, client-generated request id per submission, unique within its scope (customer device, or staff user and restaurant), with a hash of the content so reusing a key for a different order is refused (section 14.2). | None. |
| T9 | **Session theft or fixation.** Someone takes or plants a session token. | Token in a URL, or guessable. | 256-bit random token, only its hash is stored (like staff sessions), `HttpOnly`, `Secure`, `SameSite=Lax`, **the session cookie token is never put in a URL**, a new token for every session. **No token ever travels in a URL**: the invite link of revisions 3 to 8 was removed in revision 9 (D33), and joining is only by the captain's Allow. | Malware on the customer's phone. |
| T10 | **Cross-table or cross-business access.** A session for table 5 orders for table 6 or another restaurant. | Tampered ids. | The table and business are taken only from the session record, never from the request. Every query is scoped by them and every table that holds restaurant data carries `business_id` (section 14.2). Tests try to cross over (section 19). | None if tests stay in place. |
| T11 | **Staff misuse.** Lines deleted after serving, orders quietly changed. | Insider. | Audit table for session and line events; cancelling needs a reason; served lines cannot be deleted. | An owner changing their own records. |
| T12 | **Walk-out.** Without waiters, nobody notices a table that left. | No one watching. | Open tables older than a threshold are highlighted; closing an unpaid table needs a reason, writes the tab off and is reported. | Customers can still leave; this only makes it visible. |
| T13 | **Kitchen flood.** Many orders arrive at once (attack or rush). | Normal busy period or abuse. | The per-device, per-table and per-restaurant limits in section 7.10; the large-order hold; owner "Pause customer ordering" switch; batches reduce noise. | Real rushes still need capacity. |
| T14 | **Script injection through notes or names.** Text contains markup. | Free text shown on staff screens. | Notes limited to 200 characters per line and names to 20, control characters removed, rendered as text only (React escapes), never inserted as HTML; same rule for printed bills. | None. |
| T15 | **CSRF on customer endpoints.** | Cookie sent by another site. | `SameSite=Lax` cookie, JSON bodies only, and a same-origin check on every state-changing endpoint. | None. |
| T16 | **Privacy.** Location is sensitive. | Location can be requested from customers. | Location is requested only where a mode needs it (location mode, or the optional hint) and only at the moment of check-in and send. **Only the result is stored** (near, away or unknown, with a distance bucket), never coordinates, and **no coordinates go into request logs, error reports or analytics either** (the field is dropped before logging). One functional cookie per table. Sessions and devices are pruned after 30 days by the cleanup job. The permission text says exactly this (section 8.3). | None. |
| T17 | **Captain squatting.** A prankster, or a script, starts a draft at an empty table and blocks the real guests. | The first phone to add a dish becomes the captain with no proof of presence (location mode: the first device to check in). | Scanning alone creates nothing; a draft is created only by an Add. A draft with no activity for **30 minutes** ends, and it has a **hard cap of 60 minutes** in total if its first order was never accepted, so touching the list cannot hold a table. Nothing in a draft reaches staff or a station. A real group that scans a table with a draft asks to join; if the captain does not answer in **60 seconds** the owner is asked, and the owner can allow it, **give the table to the asking phone in one tap** (it becomes the captain and the squatter's browser is blocked), or reset the table. At most **5 drafts per table in 10 minutes**. **No automatic takeover.** Said plainly: **the first captain is accepted without any in-restaurant proof**; presence is judged by the owner at the first Send. | A short nuisance at worst, until staff reset the table. |
| T18 | **Browser switching and cleared cookies.** A second browser, an in-app browser (camera scanner, WhatsApp) or a private window on the same phone looks like a new person. | A cookie belongs to one browser. | The design never relies on knowing the phone: duplicates are harmless (two names for one person). A captain who switches browser must be re-admitted: the old browser's Allow, or the owner. A browser may hold independent memberships at several tables; each table still requires its own admission. | A person hopping between browsers. They still need to be admitted to send. |
| T19 | **Location denied, inaccurate or forged.** | Permission refused, weak signal indoors, mock GPS, or a direct request with copied coordinates. | Staff-accept mode needs no location at all, so a refusal never blocks a customer. Location mode: denied or unknown goes to the owner as an OK or No request (default) or is refused (a setting); inaccurate readings use the reported accuracy and a generous radius; a forged position cannot be detected and is **accepted as a residual risk**, which is why that mode carries the abuse fallback and why it is opt-in. | Forged location in location mode. |
| T20 | **Forged forwarding headers.** A caller sets `X-Forwarded-For` or `X-Real-IP` to look like another address. | `clientIp()` in `lib/auth/rate-limit.ts` L18 to L23 takes the first `X-Forwarded-For` entry, which the caller can set unless the edge overwrites it. | One canonical client IP, set by our own reverse proxy and **overwritten on every request**; the application is reachable only through that proxy. The merged deploy (PR #28) already has this shape: Caddy in front, no published app port, and Caddy's default of replacing a client-supplied `X-Forwarded-For` (section 14.8; confirmed only by S24). If the deployment cannot guarantee this, IP-based features (rate limits keyed on IP) are turned off or given a very high ceiling (section 14.8). IP is never used to prove presence. | A deployment that bypasses the proxy; the startup check and test S24 guard against it. |
| T21 | **Late or replayed approvals.** An owner taps Accept after a request expired, after the order changed, or after the table closed. | Slow owner, two owner devices, stale screen. | Requests expire after 5 minutes; an approval is bound to the request id **and** a hash of the exact content; a closed or paid session cancels its requests; the first answer wins and the second is told so (section 7.5). | None. |
| T22 | **Invite link forwarded.** | Removed in revision 9: there is no invite link or QR (D33). | Joining is only by the captain's Allow (or the owner's, after 60 seconds), so there is no link to forward. | None. |
| T23 | **A remote or wrong request is accepted.** A person away from the restaurant who saved the table QR starts the draft or sends the first order while a real group sits at the table, and a busy owner taps Accept. | Showing "Table 5" does not tell a genuine request from a remote one. The match phrase of revisions 6 to 8 closed this, but it made the first order slower at the busiest moment, so the owner removed it (D31). | The owner can see whether people sit at Table 5 and compares the dishes on the card with the table; a card for an empty table is declined. The **2-minute "Nobody at this table?" undo**, the large-order hold, the per-table limits and a **10-second Undo on Decline** apply. A real group locked out by a remote captain asks to join; the owner is asked after 60 seconds and can **give the table to the real group's phone in one tap** or reset the table. | **Accepted by the owner's decision of 2026-11-16, and said plainly: once a remote captain has been accepted, it and anyone it admits can keep sending orders without any further approval until the owner removes them** ("Nobody at this table?" within 2 minutes of the first order, Reset or Give the table to another phone at any time). What bounds the harm is the per-table caps (submissions per device and per table), the large-order hold and the kitchen's deliberate Start, **not a limit of one order**. A remote person who is accepted and keeps ordering costs wasted food until the owner notices. |
| T24 | **Names are personal data.** What people type about themselves could be seen or kept. | A name is required for the shared list. | A name can be any nickname. It is asked **once**, stored **only** in `table_session_devices.nickname` (never copied onto an order line), returned only to **members** of that session (a phone that has only asked to join gets none, and the "already has an order" screen shows none), **never returned by the owner, kitchen, bar, waiter, receipt, analytics, export or audit endpoints** (staff screens say "Guest 1", "Guest 2" where a member must be picked), set to null **in the same transaction that closes the session for every close reason**, not remembered on the phone, and not written to logs or error reports (section 8.3, S44, S45). | Other people at the table see the names while the table is open; that is why they are shown. |

---

## 7. Starting a table, sessions and the captain

### 7.1 What a session is, and the three ways a table can start

A **table session** is a server-side record: this table, this restaurant, a status, an expiry. Each browser admitted to it holds a random cookie that maps to a **member** (a device row) with a role. The cookie is not tied to the URL, so sharing the URL shares nothing.

**How a new table starts ordering is a per-restaurant setting** (`table_start_mode`, decision D19):

| Mode | How a new table starts | Staff taps | Location | Status |
|---|---|---|---|---|
| **Staff accept** | The captain's first Send of a new table waits for one **Accept** tap | One per table visit | Not needed. Optional hint, off by default | **Default** |
| **Automatic by location** | The phone checks in by location; the first phone becomes the captain; the owner is asked only in exceptions | Normally none | Required, with honest limits (T19) | Opt-in, after the indoor pilot (section 16) |
| **Pay first** | The customer pays by Bhutan QR before the first order | None | None | **Later.** Needs a way to confirm payment (D20) |

Why staff accept is the default: no phone signal (location, cookie, printed code) can prove that a person is sitting at table 5 right now. Only a person in the room can, or a payment. One tap per group, after a glance at the table (which can mean a short walk), is far less work than writing every order by hand, and after that tap everything is effortless for the table.

### 7.2 How a table starts

#### Staff accept (default)

```mermaid
flowchart TD
    A["Anyone scans and browses the menu"] --> B["Customer taps Add"]
    B --> C{"Ordering on and not paused?"}
    C -->|No| C1["Show: ordering is not available, please ask the owner"]
    C -->|Yes| D{"Does the table have a draft or an open session?"}
    D -->|No| E["Ask for a name: this phone starts the draft and is the captain"]
    D -->|Yes| F["Ask for a name and ask to join: the captain taps Allow"]
    F -->|No answer in 60 seconds| F1["The owner is asked to allow or decline"]
    E --> G["Everyone adds dishes to Our order"]
    F -->|Allowed| G
    F1 -->|Allowed| G
    G --> H{"Is the table already open?"}
    H -->|Yes| I["Anyone admitted taps Send, per the setting: the order goes to the stations at once"]
    H -->|No| J["The captain reviews the list and taps Send"]
    J --> K["Request to the owner: Table 5 wants to order, with the dishes and total"]
    K -->|Accept| L["Table opens and the order goes to the stations"]
    K -->|Decline| M["Show: we could not confirm your table, please ask the owner"]
    K -->|No answer in 5 minutes| N["Back to the draft: please ask at the counter"]
```

In steps:
1. **Browsing is always open.** Anyone who scans can read the menu. Nothing is created until someone taps Add, so an old scan or a bot cannot occupy a table by opening a page.
2. **The first Add at a table with no session starts a draft.** The phone is asked for a name (section 8.3) and becomes the **captain**: "You started the order for Table 5". The draft is a shared list on the server for this table. **Nothing in it is visible to staff or the stations.**
3. **Friends join.** A friend who scans the same QR and taps Add sees "Table 5 already has an order" (**never who started it**, because the phone is not admitted yet), gives a name and taps **Ask to join**. The phone is given a number, "You are Guest 3", and its dishes stay in **My list** on the phone. The captain's phone shows "Pema (Guest 3) wants to join. **Allow** / No". If the captain does not answer in 60 seconds the owner is asked: the owner's card shows "Guest 3 wants to join Table 5" with **Allow**, **Decline** and **Give the table to this phone**, and no name (section 9.1). When allowed, the friend's dishes merge into **Our order** (but not while the first order waits for staff, see step 4). Joining is never automatic, and there is no invite link or QR (D33).
4. **The captain sends the first order once**, when the group has decided. The first order is **always sent by the captain**, whatever the "who can send" setting says: it is the group's one combined order and the one staff check. While it waits, **the list is locked and nothing is added to it**: a friend can still ask to join and be allowed, but **their dishes merge only after the owner has accepted the order, or the request has expired and the draft is open again**, so the content the owner is deciding on never changes (T21). After a **Decline** the session is closed and nothing merges: the joiner's dishes stay in that phone's own My list and it must ask to join a new session. The captain's phone shows the **table number large** and "Show this screen to any staff member".
5. **The owner's card** shows the table number, how long ago, **the dishes with quantities and the total, and nothing about the people** (no names, T24). The owner looks at the table: if people are sitting there, **Accept**; if nobody is there, **Decline**. Accept opens the table and sends the order to the stations in one tap, and it makes that phone's draft the table's open session. **Decline** shows a **10-second Undo** on the owner's screen so a misclick is caught before a real table is locked out; after that the draft is closed, its names are deleted on the server, and that browser cannot ask again for the rest of the day (the owner can undo this with Reset). **The dishes are not lost: they stay in the captain's own My list on that phone** (dishes only, no names), so after a mistaken Decline the group can send them again. If nobody answers within 5 minutes the draft opens for editing again with "Please ask at the counter", and the list is kept.
6. **Later rounds need no approval.** Anyone admitted can add and send (setting "Who can send", default "anyone in the table", or "only the captain"). The order goes to the stations at once, with a 10-second Undo.
7. Payment, an owner action or 2 idle hours ends the table (section 7.4). Every phone is back to browse-only, **every name is deleted**, and a link saved from yesterday shows the menu only.

What this covers: the wrong sticker (the card names the table and the owner can see who is sitting where), a prankster at an empty table (the owner sees nobody there and declines), a remote or old-scan order (nobody is at the table, so it is declined; for an occupied table see T23, an accepted and limited risk), and an outsider joining a real group (the captain must Allow). What it does not cover is written in T17 and T23.


**Optional location hint** (setting "Show staff if the phone is at the restaurant", off by default, requires the restaurant's location). The phone is asked for its location when it sends. The card shows **At the restaurant**, **Away (about 2 km)** or **Not shared**. A refused permission never blocks ordering. A later send from a phone that is clearly **away** is held for the owner's OK. It is a hint for a busy owner, not a gate, because a browser can forge it (T19).

#### Automatic by location (opt-in)

```mermaid
flowchart TD
    A["Customer taps Add on the menu"] --> B{"Ordering on and not paused?"}
    B -->|No| B1["Show: ordering is not available, please ask the owner"]
    B -->|Yes| D{"Where does the phone say it is?"}
    D -->|Away from the restaurant| D1["Show: you seem to be away from the restaurant"]
    D -->|Near the restaurant| E{"Does the table already have members?"}
    D -->|Cannot tell| F["Request to the owner: OK or No, expires in 5 minutes"]
    F -->|OK| E
    F -->|No or expired| F1["Show: the owner could not confirm you"]
    E -->|No| G["This phone becomes the captain"]
    E -->|Yes| H["Ask to join: the captain taps Allow"]
```

The location check in words:
- **Names, joining and undo work as in staff accept**: a name is asked when a phone becomes the captain or asks to join, there is no invite link, a friend joins with the captain's Allow, names are deleted when the table closes, and the Undo is 10 seconds. The location mode has no draft state: the first phone to check in near the restaurant opens the session directly.
- The owner sets the restaurant's location once, standing in the restaurant, and **confirms the pin on a map** with the reported accuracy shown (section 9.3). The preset radius is **Normal, 150 m**; Small (60 m) and Large (300 m) are the other choices.
- The phone reports a position and an accuracy. The server compares the distance to the restaurant, allowing for the accuracy: **near** if the distance is at most the radius plus the reported accuracy (capped at 100 m), **away** if clearly beyond that, **cannot tell** if there is no position (permission refused, location off, no signal) or the accuracy is worse than 300 m.
- **Cannot tell** goes to the owner as a request (section 7.5) by default; a setting makes it a plain refusal (decision D16). By default the check repeats **at every Place order**, because a previous check does not prove the phone is still there. An optional grace period (advanced, default off) lets a verified phone send while location is unknown for a set number of minutes. It is tied to a server timestamp and to that device and session. It means a phone may leave during that time. An **away** result is always refused, grace period or not.
- **This is a browser claim.** It stops honest remote use and casual curiosity. It does not stop someone who forges it. The mode is therefore opt-in, and it carries the abuse fallback in section 7.5.
- Restaurant Wi-Fi matching is **not part of the first release** (shared guest Wi-Fi and carrier addresses make it unreliable). If it is added later it must need an explicit network confirmation, only resolve **cannot tell** and never override **away**.

#### Pay first (later)

The customer pays by Bhutan QR before the first order is accepted. We already have a payment QR page and a QR builder, but the app cannot confirm that a payment arrived: today a non-cash payment is recorded by staff with a journal number. Without a confirmation source (a bank or NQR notification), "pay first" would need a staff tap or would trust a typed number that anyone can fake. So the mode is **reserved in the setting but not built** until a confirmation source exists (D20, a short spike before any build).

### 7.3 Members, the captain and who can send

- **Members and names.** Each admitted browser is a **member**. A phone is asked **once**, "Your name for this table" (required, up to 20 characters, any nickname will do), when it starts the draft or asks to join. The name is shown only to the people at that table and is **deleted when the table closes** (section 8.3). It is kept in one place, `table_session_devices.nickname`, and the phone does not remember it, so the next table asks again. Staff screens never show names; where an owner must pick a member they are "Guest 1", "Guest 2" in join order (T24). **Every member's own phone shows its number** ("You are Guest 2"), so the owner can ask at the table "who is Guest 2?" and a squatter can be told from the real group without any name or code. The number is not personal data and is kept with the member record only while the session lives.
- **The captain** is the first member: the phone that started the draft, or in location mode the first phone to check in. The captain admits and removes people and **sends the first order**.
- **Who can send.** The **first order of a table is always sent by the captain**. After the table is open, the setting decides: **anyone in the table** (default in staff-accept mode, because a person admitted each member) or **only the captain** (suggested for location mode). Guests who cannot send see "Pema is placing the order" and a button **Ask Pema to send**.
- **Joining** (one way: there is no invite link or QR, D33).
  - A friend who scans a table that has a draft or an open session and taps **Add** sees "Table 5 already has an order" with **no name** (a phone that is not admitted yet learns nothing about the people at the table), is asked for a name and taps **Ask to join**. The captain's phone shows "Pema (Guest 3) wants to join. **Allow** / No" (the name is for the people at the table). If the captain does not answer in 60 seconds the owner gets the request (section 7.5; the owner's card shows "Guest 3" and no name). **Joining is never automatic.**
  - **What happens to the friend's My list.** When the captain taps Allow, the friend's My list **merges into Our order** as unsent lines that show the friend's name, **except while the table's first order is waiting for staff**: the content of a request being decided is bound to the owner's answer (T21), so the merge waits until the owner has accepted or the request has expired (the draft is then open again). After a Decline the session is closed (7.4) and nothing merges: the friend's dishes stay in that phone's own My list and it must ask to join a new session. Meanwhile the friend sees "You are in. Your dishes will be added in a moment." **Nothing is sent automatically.** Before the first order the captain reviews and sends; after the table is open, anyone (per the setting) reviews the shared list and taps Send. The friend sees "You joined Table 5. Your dishes are in Our order."
  - A friend who is answered **No** is blocked from this table for the session.
  - Location mode: a phone that checks in near the restaurant at a table that has members asks to join, and the captain taps Allow.
- **Removing someone.** The captain removes a member with one tap; their unsent items leave the list and that browser is blocked from the table for the session. A member who was admitted by the owner or by an earlier captain can be removed only by the owner, so a newcomer cannot push out the people who were there first.
- **Takeover (when only the captain sends).** A guest taps "I'll place the order". The captain's phone shows Allow or No. **No answer is not a yes**: after 60 seconds the owner is asked "A guest wants to place the orders for Table 5 and the captain is not answering. Allow / No" (no name on the owner's card). The owner can also assign the captain at any time. If the captain's phone dies, the owner assigns a new one; until then nobody else can send the first order.
- **A captain who changes browser** is a new device and must be re-admitted the same way (the old browser's Allow, or the owner; section 7.7).


### 7.4 Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Draft: first Add from a phone
    Closed --> Open: location mode, the first phone checks in near the restaurant
    Draft --> Awaiting: the captain sends the first order
    Draft --> Closed: no activity for 30 minutes, 60 in total, or owner reset
    Awaiting --> Open: owner accepts
    Awaiting --> Draft: no answer in 5 minutes
    Awaiting --> Closed: owner declines
    Open --> Open: members join and orders are sent
    Open --> Closed: payment is recorded
    Open --> Closed: owner closes or resets the table
    Open --> Closed: nobody orders for 2 hours
    Open --> Closed: no live lines for too long
    Open --> Closed: the table QR is replaced
```

A session has four states: **draft** (the shared list is being built, nothing is visible to staff), **awaiting** (the captain sent the first order and the owner has not answered), **open** (the table is ordering) and **closed**. Every transition to closed **deletes the names of that session** (see below).

Rules:
- **One live session per table** (a draft, awaiting staff or open), enforced by a unique partial index. Several requests may be pending, but a session opens only when one is accepted.
- **Drafts.** A draft ends after **30 minutes without activity** (adding or changing dishes, joins, answers; a page open or live updates do not count) and after **at most 60 minutes in total** if its first order was never accepted, so touching the list cannot hold a table (T17). It also ends on a decline, an owner reset or a replaced QR. Ending a draft deletes its list and its names. At most **5 new drafts per table in 10 minutes**.
- **Names are deleted when any session closes**, whatever the reason (paid, owner closed or reset, idle expiry, empty timeout, QR replaced, declined, draft ended). The same transaction that closes the session sets every `nickname` of that session to null (14.3). A table that is resumed after an idle lock asks the requesting phone for its name again.
- **Expiry is enforced where it is read, not only by the scheduler.** Expiry is computed on read (14.3), so a session can be logically expired before the tick has closed it. Therefore: (1) **customer endpoints treat an expired session as closed** and return no names and no list from it; (2) **the Add endpoint first closes an already-expired session**, clearing its names in the same transaction, **before** it inserts the new draft (the unique index on live sessions would otherwise block a new draft at that table until the tick runs); (3) the scheduler's tick does the remaining follow-up (notices, cleanup) and a late tick therefore changes nothing a person can see.
- **Closing a session never completes the bill.** Idle expiry or an owner close only stops ordering. The tab stays open until payment, so no revenue is lost. Recording the payment closes the session with reason `paid`. **An owner reset is the exception (decision of 2026-11-21): it wipes the table's orders** (below).
- **"Idle" means:** the table has an open, unpaid tab and nobody has sent an order, changed the basket, asked for the bill or answered a request for **2 hours** (decision D8, answered). Having a page open, and a page's own live updates, do **not** count; otherwise a forgotten open phone would keep the session alive for ever.
- **Empty timeout (open sessions).** An **open** session is **empty** when it has **no non-cancelled lines**: everything that was sent was cancelled or undone (the 10-second Undo, a customer's line cancel, a kitchen cancel). An empty open session closes after **10 minutes without activity** (basket edits, joins and answers count as activity) **or 30 minutes in total since it became empty**, whichever comes first. The hard cap stops a squatter from holding a table by touching the basket (T17). **A draft is not governed by this rule** (a fresh draft has no lines yet and must not lose its list at 10 or 30 minutes while the group is still editing it): a draft follows only the draft rules above (30 minutes without activity, 60 in total). Once a live line exists, the idle rule takes over. When an empty open session closes, its tab has nothing to pay and is closed at **Nu. 0** (`written_off` with reason `empty`, excluded from reports), so it never blocks the next party.
- **The list lives with its draft or session.** A group that takes long to decide does not lose its list while the draft is alive (30 minutes without activity). When a draft ends, its list and names are deleted.
- **What recovery is allowed after each closure:**

| Closed because | What can happen next |
|---|---|
| Payment recorded, or the owner closed the table | Menu only. A new party starts a new draft (or check-in). |
| 2 idle hours with an open tab | **Resume needs one owner tap.** A phone that was a member of that session taps Add and sends a `resume` request (section 7.5). The owner's card says "Table 5 is back, tab Nu. 480" and shows the dishes waiting (no names); **Accept reopens the table for the requesting phone only**, which becomes the captain of the reopened session and is asked for its name again. **Other former members are not restored**: if they are still at the table they ask to join like anyone else (tap Add, the captain taps Allow), so a phone that left earlier cannot ride on someone else's resume. There is **no silent recovery**, so nobody at home can add to an old tab. A resume request is accepted for up to 6 hours after the session's last activity; later than that the table is treated as a new party. In location mode the location check repeats as well. New phones over the same tab need the owner's choice (see the unpaid-tab rule below). |
| Empty timeout (open session) | No live lines, so nothing to pay. The empty tab is closed at Nu. 0 and the session's names are deleted. |
| Draft ended (30 minutes idle, 60 in total), owner reset of a draft, or a Decline | The list and all names are deleted. Menu only; a new party starts a new draft. A Decline also blocks the captain's browser for the day. |
| Owner reset | Intended to revoke access: **no recovery.** Everyone is admitted again; blocked phones stay blocked unless the owner clears them. **Since 2026-11-21 it also wipes the table's orders:** every line on the open tab is cancelled in whatever state it is (served too; reason `table_reset`), the kitchen's and bar's queues and the Tables screen empty in the same moment, and the tab is written off at Nu. 0 as `empty`, so it is never revenue and the table is free for the next party. Use Close, not Reset, when the bill is still to be paid. |
| Table QR replaced | Members are cleared; the tab stays. |
| "Nobody at this table?" undo, or a Decline | **No recovery.** That browser is blocked for the day. |

- **An unpaid tab from an earlier party blocks a new party.** The unique index allows only one open order per table (F2), so a new group would silently add to the previous party's bill. Before a **new** phone (not a member of the old session) can open a session over an unpaid tab, the owner chooses: record its payment, **write it off** (new status `written_off`, shown as a loss in reports) or deliberately continue it. In staff-accept mode this question is part of the Accept card ("Table 5 still has an unpaid tab of Nu. 480"). The guests see "The owner will be with you shortly".
- **Submissions still waiting for the owner when a session closes** (for example payment is recorded at that moment) are cancelled with the session; the customer is told.
- **Moving a table** (`switchOrderTable`) moves the session with the tab. Members are bound to the session, not to the table id, so they keep working and the header shows the new table number.
- **Replacing or archiving the table's QR** closes the live session with reason `table_replaced`.
- **Re-scan after close:** the menu is shown read-only; the next Add starts a new draft.
- **The idle limit and the empty timeouts are settings.**

### 7.5 When the owner is asked, and the one-tap undo

Every question to the owner uses **one mechanism**, a request, so expiry, cancellation and "first answer wins" are defined once:

| Kind | When | The customer sees while waiting |
|---|---|---|
| `first_order` | Staff accept: the captain's first Send of a new table | "Staff will confirm your table in a moment. Your order is saved." |
| `join` | A phone wants to join and the captain did not answer in 60 seconds. The owner's card has **Allow**, **Decline** and **Give the table to this phone** (makes it the captain, removes the squatter's captain role, blocks the squatter's browser) | "Waiting for the person who started this order to let you in" |
| `unknown_location` | Location mode: the position cannot be confirmed | "The owner will confirm in a moment" |
| `large_order` | A submission is over the limits in 7.10 | "The owner will confirm in a moment" |
| `far_send` | The optional hint is on and the phone is clearly away | "The owner will confirm in a moment" |
| `takeover` | Only the captain sends, and the captain did not answer | "Waiting for the owner" |
| `resume` | A former member asks to continue after an idle lock (section 7.4) | "The owner will confirm in a moment" |

Rules for every request:
- It **expires after 5 minutes** (setting). The customer then sees "Please ask at the counter" and the owner's card disappears. An approval that arrives for an expired request is **rejected** with a short message to the owner.
- An approval is bound to the **request id and a hash of the exact content** (items, quantities, table). If the customer edits the order, a new request is needed.
- A closed or paid session, or a decline, cancels its pending requests.
- **If two owner devices answer at the same moment, the first answer wins**; the other is told "Already answered".
- Held lines are not visible to the kitchen and not in the bill until accepted.
- **How the owner checks a request.** The card shows the table number, the dishes with quantities, the total and how long ago, and **no names**. The owner looks at the table and taps **Accept** if people are sitting there, or **Decline**. It is one tap, but it still needs a glance at the table, which can mean walking there; that is why the request expiry is 5 minutes, and the pilot measures the whole time from request to Accept. The match phrase of revisions 6 to 8 was removed (D31) because it made the first order slower at the busiest moment. What it guarded against (a remote person asking for a table where a real group sits) is now an accepted and limited risk (T23). The same rule holds for first orders, joins, resumes and takeovers.
- **Requests from one table are grouped on one card but stay separate.** The card lists each request on its own row with its own dishes, Accept and Decline. **One tap on Accept approves exactly one request; there is no "accept all"**, so approving one request never authorizes another browser that asked for the same table. The alarm for a request card **repeats at most 3 times**, after which a silent badge stays until someone answers. A restaurant-wide flood (more than 30 requests in 10 minutes) raises **one notice** offering "Pause customer ordering"; it never blocks tables by itself.

**The undo that is always there.** After the **first order of any session** is sent, that table's card shows **"Nobody at this table?"** for 2 minutes. One tap cancels the order, closes the session and blocks that browser for the day. The kitchen has already been told, so a fake order may start being cooked; the kitchen's "Start" is a deliberate tap, which usually leaves time to undo.

**Abuse fallback (location mode).** If the undo or Decline is used 3 times in 30 minutes, the restaurant **switches to staff accept for 1 hour**, the owner is notified, and the owner can end the fallback early. The per-table request cap and the one-notice rule above apply in every mode. These reduce harm. They do not prove presence.

### 7.6 Notifications for these events
New requests, held orders and bill requests raise sound, the repeating alarm and (once push exists) a push notification to the owner (section 10). A new order raises them to its station.

### 7.7 The cookie, and why it is not a phone id

| Property | Value |
|---|---|
| Name | `tzs_table_<tableId>`; the legacy `tzs_table` cookie is accepted by updated clients only at its own table |
| Value | 32 random bytes, base64url. Only the SHA-256 hash is stored. |
| Flags | `HttpOnly`, `Secure` (production), `SameSite=Lax`, path `/` |
| Lifetime | 24 hours in the browser; the server still enforces session expiry and closure |
| Scope | One cookie per table, mapping to one member in one session (or to a pending request). A browser can hold several independent table cookies. A new session issues a new token. |

**There is no invite link or QR** (revision 9, D33), so no token is ever in a URL (T9) and there is nothing to swap, redact or expire. Joining is only by the captain's Allow (section 7.3).

**A cookie belongs to one browser, not to one phone.** Chrome and Safari on the same phone have separate cookies, so do the in-app browsers that camera scanners, WhatsApp and Facebook open, and so does a private window. Consequences, all accepted and designed for:
- The **same person can appear twice** (under two names). Harmless.
- A **captain who changes browser** is a new device. It is re-admitted through the old browser's Allow or the owner (section 7.3).
- **One browser can be at several tables at once**, with a separate cookie and order for each. Every request selects the displayed table and checks the cookie belongs to it. Starting at another table leaves the old party untouched; admission and send permissions are enforced separately per table.

### 7.8 What every customer endpoint does first

1. Read the cookie, hash it, look up the member and its session (or the pending request).
2. Reject if the member is removed or blocked, the session is not **live** (a draft, awaiting staff or open) or it has expired. Expiry is checked on every call, not by a timer.
3. Take `business_id` and `table_id` **from the session record**.
4. Take the client IP only from the **trusted proxy value** (section 14.8); if that cannot be trusted, skip IP-keyed limits.
5. Apply the limits in 7.10.
6. Only then do the work.

### 7.9 What the customer screens must never do
- Never show a technical word: no "session", "captain", "check-in", "token", "request id" (section 8.3 lists the plain words).
- Never ask the customer to type a code or sign in.

### 7.10 Limits (all configurable, these are the proposed defaults)

| Limit | Default |
|---|---|
| Lines per submission | 30 |
| Owner's OK needed above | **15 lines, or a total quantity of 60, or a total value of Nu. 5,000** (whichever is reached first; value is computed by the server) |
| Quantity per line | 20 |
| Note length per line | 200 characters |
| Name length | 20 characters |
| Submissions per device | 6 per 10 minutes; at least 10 seconds apart |
| Open requests | 1 per device, 3 per table |
| Drafts | One live session per table; **at most 5 new drafts per table in 10 minutes**; a draft ends after 30 minutes without activity or 60 in total if its first order was never accepted |
| Undo time | **10 seconds** (setting, 5 to 15): the customer's undo after Send, the owner's Decline undo and staff actions |
| New requests per table | **5 per 10 minutes** (the QR token is public, so a cookie-less script is limited by table, not by device). Members of an open session are not requests and are not affected |
| Restaurant-wide requests | **No blocking cap.** More than 30 in 10 minutes raises one owner notice offering "Pause customer ordering" |
| Request alarm | repeats at most 3 times per card, then a silent badge |
| Submissions per table | 40 per hour |
| Per IP address | **No small allowance.** A high backstop only (for example 300 requests per hour per restaurant and IP), and only when the IP is trusted; tuned from pilot traffic. Limits are mainly per restaurant, table, session and device. |
| Bigger orders than the caps | placed by the owner |

Rate-limit events reuse the existing mechanism in `lib/auth/rate-limit.ts`; the `kind` list in `010_auth_attempts.sql` is extended (section 14.4).

### 7.11 Kill switches

- **Pause customer ordering** (owner, one tap): customers see "Ordering is paused, please ask the owner". The owner can still order. For rushes, kitchen problems or abuse.
- **Customer ordering enabled** (per restaurant, default off): the whole feature is invisible when off. The location features can only be turned on after the restaurant's location has been set.
- **How a new table starts** can be changed at any time; open sessions keep running under the mode they started with.

---

## 8. Customer flow

The sequence below is the default (staff accept) mode.

```mermaid
sequenceDiagram
    participant C as Captain phone
    participant F as Friend phone
    participant S as Server
    participant O as Owner screen
    participant K as Kitchen or bar screen
    C->>S: Scan QR, tap Add, enter a name
    S-->>C: You started the order for Table 5
    F->>S: Scan QR, tap Add, enter a name, ask to join
    S-->>C: Pema wants to join, Allow or No
    C->>S: Allow
    S-->>F: You joined Table 5
    F->>S: Add Beer x2 to Our order
    S-->>C: Our order updated, Pema added Beer x2
    C->>S: Review the list, tap Send
    S-->>C: Staff will confirm your table, your order is saved
    S-->>O: Table 5 wants to order, 4 dishes, Accept or Decline
    O->>S: Accept
    S-->>C: Table 5 is open and your order was sent
    S-->>K: New lines for your station
    S-->>O: Table 5 is ordering, undo for 2 minutes
    K->>S: Preparing, then Ready
    S-->>O: Ready to serve
    O->>S: Serve all ready items for Table 5
    S-->>C: Status updates for the whole table
    S-->>F: Status updates for the whole table
    F->>S: Later, add a dish and tap Send
    S-->>K: New lines for your station, no approval needed
```

### 8.1 Screens and states

| Situation | What the customer sees | What they can do |
|---|---|---|
| Menu, feature off for this restaurant | The menu as today | Browse only |
| Menu, no shared list at this table yet | The menu with **Add** buttons. The first Add asks for a name (8.3) and starts the table's shared list; the phone becomes the captain: "You started the order for Table 5" | Browse, add dishes |
| The captain's first Send, waiting for staff | The **table number in large type**, and "Staff will confirm your table in a moment. Your order is saved." with "Show this screen to any staff member". The list is locked while staff answer; a missed alarm becomes a quick check at the counter | Wait, or take the order back (the list opens for editing again) |
| Add at a table that already has a draft or an open session | "Table 5 already has an order." with a name field and **Ask to join** (no name of anyone at the table is shown) | Ask to join |
| Allowed to join | "You joined Table 5. Your dishes are in Our order." | Review the shared list; send when the table is open (per the setting) |
| Staff declined, or the request expired | "We could not confirm your table. Please ask the owner." (expired: "Please ask at the counter") | Back to the menu |
| The draft ended (nobody used it for a while, or the owner reset it) | "This order was closed. Tap Add to start again." (the list and names are gone) | Start again |
| At the table, captain | **Our order**: dishes grouped by person, your own first, one total, **Send to kitchen** | Add, change, send, remove a member, allow a join |
| At the table, joined friend | The same list with each line showing who added it | Add, change own items; send once the table is open (if "anyone can send") |
| Any member | A small label "You are Guest 2" (join-order number, not a name) | none; it lets the owner ask "who is Guest 2?" |
| Joined while the first order waits for staff | "You are in. Your dishes will be added in a moment." | Wait |
| Joining, waiting for the captain | "Waiting for the person who started this order to let you in" and "You are Guest 3" | Wait |
| A friend asks to join (captain sees) | "Pema wants to join. **Allow** / No" | Allow or No |
| Only the captain sends (setting) | "Pema is placing the order" and a button **Ask Pema to send** | Add, change own items, ask |
| Order sent | Live status per line: **Sent**, **Preparing**, **Ready**, **Served**; a **10-second Undo** right after sending | Add more; cancel a line that is still Sent; ask for the bill |
| Item sold out while ordering | The item is greyed with a **Sold out** badge and listed last; a line already in the list is flagged | Remove it; send the rest |
| Bill asked for | "The owner is coming with your bill" | Ordering more cancels the request |
| Paused | "Ordering is paused, please ask the owner" | Browse only |
| Table locked after 2 idle hours | "Tap Add to ask the owner to reopen your table" | Tap Add; the owner confirms with one tap (section 7.4) |
| Waiting for the owner to reopen | "The owner will confirm in a moment" (after 5 minutes: "Please ask at the counter") | Wait |
| Location mode: checking | "Checking that you are at the restaurant..." | Wait |
| Location mode: far away | "You seem to be away from the restaurant. Ordering works only at the restaurant." | Browse only |
| Offline or slow | The list is kept; Send retries safely (same request id) | Wait |

Screen words versus stored values: **Sent** = `pending`, **Preparing** = `preparing`, **Ready** = `ready`, **Served** = `served`, **Cancelled** = `cancelled`.

The confirm screen says "You are ordering for **Table 5** at **Restaurant name**" in large type, so a customer who sat down at table 6 but scanned table 5's sticker notices before sending (E53).

**The shared list ("Our order").** Grouped by person, your own items on top, one total for the table:

```
You (Karma)   Momo x2          Nu. 360
              Ema Datshi x1    Nu. 250
Pema          Momo x1          Nu. 180
              Coke x1          Nu. 60
4 dishes, Total Nu. 850        [Send to kitchen]
```

- **No "already in the order" warnings.** Groups often want the same dish; seeing who added each line is enough to spot a real mistake.
- You edit your own items freely. **Removing a friend's item needs one confirm tap** ("Remove Pema's Coke?").
- Friends' lines appear with a short highlight, not a pop-up.
- The kitchen ticket combines by dish ("Momo x3") without names. **Names appear only on the phones of the people at that table**; the owner, kitchen, bar and waiter screens never show them (T24).

### 8.2 Rules for the order itself

- **A send consumes the shared list exactly once.** Pressing Send names the exact list rows and versions the customer reviewed, and the server takes those rows and creates their order lines in one atomic statement (14.3). If a second member sends the same rows a moment later, they are already consumed, so nothing is billed twice: the second phone gets "Already sent" and the earlier result (or "The order changed, please check it" if rows changed). Lines added or edited after the screen was reviewed are **not** included in that send; they stay in Our order for the next one. Two portions of the same dish that were deliberately added as two list rows are both valid; this rule is about consuming the same row twice, never about rejecting matching dishes.
- A submission is **atomic**: all lines are accepted or none. If one line is invalid (sold out, removed from the menu), the server answers with the list of bad lines and nothing is saved; the list marks them and the customer fixes it and sends again.
- The customer sees the **total** (items, tax and service charge) before sending; the bill is final at the counter (decision D12, answered).
- **What Undo and cancel do to the shared list.** The **10-second Undo** cancels the whole submission and **returns its rows to Our order**: their `consumed_by_submission_id` is cleared and their version is bumped, so nobody has to re-add everything and no other member's pending send can mistake them for the old rows. **Cancelling a single sent line** cancels that line only; its list row stays consumed and does not come back (the customer adds the dish again if they want it).
- After sending, the button turns into the status ("Sent, Preparing") with a **10-second Undo**, so nobody sends twice out of doubt. A customer can **cancel a line only while it is still Sent** (not yet Preparing; decision D9, answered). If the kitchen starts it at the same moment, whoever commits first wins and the other gets a clear message. Cancel rights follow **who added the line** (`added_by_device_id`), not who pressed Send and not the display name: if A sends B's line, B can still cancel it while it is Sent, unrelated C cannot, and two people with the same nickname do not share permissions. The captain can cancel any line.
- A line the kitchen cannot make is cancelled by the kitchen with a reason, the item can be marked sold out in the same tap, the table sees a message, and the bill adjusts.
- Notes are per **line** (allergies, "no onions") and the order-level note stays as well (F3). The screen says notes are requests, not guarantees.
- **Customers never change a status.** They cannot mark food as served or received. Only kitchen, bar, the owner and, where a restaurant has one, a waiter (who keeps today's "served after ready" action) move statuses (decision D3, answered).

### 8.3 Plain words and the permission message

The customer screens use short words and large buttons; no technical terms.

| Instead of | The screen says |
|---|---|
| Session | "Table 5" |
| Request, first order | "Staff will confirm your table in a moment" |
| Captain | "You started the order for the table" / "Karma started the order" |
| Takeover | "I'll place the order instead" |
| Basket | "Our order" (a shared list) |
| Joining | "Ask to join" / "Waiting for the person who started this order to let you in" |
| Held for approval | "The owner will confirm in a moment" |
| Declined, expired | "We could not confirm your table. Please ask the owner." |

**Location message** (only in location mode, or when the optional hint is on), shown before the phone's own location prompt:
"To order here, we check that you are at the restaurant when you start and each time you send an order. We do not save your location. **[Continue]**". If the phone refuses, the screen offers one button, "Ask the owner", and a small "How to turn on location" help. In the default staff-accept mode the customer is never asked for location.

**Name message** (shown once, when a phone starts or asks to join a table's list; a name is required; short on purpose):
> **Your name for this table**
> Your friends see it next to your dishes. It is deleted when the table closes.
> **[Continue]**

This must stay true, so it is a design rule and a test (S44, S45): the name is stored only on the member record, never on order lines, never shown to staff, set to null when the session closes, and not remembered on the phone.

**Captain message** (shown once, right after the first Add):
> **You started the order for Table 5.**
> You decide who joins and you send the first order.

**Friend messages.** While waiting (not yet admitted, so no name of anyone at the table): "Waiting for the person who started this order to let you in." After Allow: "You joined Table 5. Your dishes are in Our order."

Other customer rules:
- No sign-in, no code, no account. A name is asked once per table (required, any nickname; no Skip) and is deleted when the table closes.
- Tap count in the default mode: scan, Add (and your name, once), Add, Send. Only the captain's first Send of a table waits for staff.
- Buttons are at least 48 px high; fonts follow the phone's text size. Sold-out items sort last, every dish has its own Add button, and an "Our order" bar stays at the bottom. (The customer-menu redesign on `ui/new-design` is expected to follow these rules.)

---

## 9. Staff flows

### 9.1 Tables screen (owner)

One screen with one big card per table. The card colour says what to do:

| Card | Meaning | Owner action |
|---|---|---|
| Grey | Empty | none |
| Green | Ordering (shows the number of people; no names) | none |
| Orange | **Needs you**: a request (a table wants to order, a join, a large order, and so on). Each request has its own row with the **dishes, quantities and total, and no names**; look at the table and decide. | **Accept** or **Decline** for that request (Decline keeps a 10-second Undo). There is no "accept all" |
| Blue | Bill asked for | Take payment, close table |
| Small badge "To serve" | Items are Ready | **Serve all** |

Other actions: **Nobody at this table?** (visible 2 minutes after a session's first order, section 7.5), **Reset table** (everyone is admitted again), **Close table** (after payment), **Close unpaid** (reason required; writes the tab off), **Move table** (owner or waiter, as today), **Assign captain**, **Allow a join** or **Give the table to this phone** in one tap (when the captain is not answering; the card shows the asking phone's number, for example "Guest 3", and the owner can ask at the table "who is Guest 3?"). Where an owner must pick a member (assign captain) the members are "Guest 1", "Guest 2" in join order: **staff screens never show customers' names** (T24). Tables open longer than the threshold (default 4 hours) are highlighted (T12).

### 9.2 Station screens (kitchen, bar)

A queue with three columns: **New**, **Preparing**, **Ready**. A ticket is one table, showing only that station's lines, with notes. One big button per ticket moves it forward: **Start**, then **Ready**. Other actions: Cancel line (with a reason), Mark sold out. A second tab shows the **combined prep list** (section 13). The owner has an "All" view with both stations side by side and a **To serve** list across tables.

A restaurant with `separate_bar` off has only the kitchen screen, and it receives every line.

**Tickets show no names.** A line that is still inside its **undo time** (10 seconds after it was sent) is shown as "just sent" and its **Start** button becomes available when that time has passed, so an order the customer undid is never cooked by mistake. A line the customer undoes disappears from the queue.

### 9.3 Owner settings page

One short page. Every setting has one line of help text and a safe default:

| Setting | Choices | Default |
|---|---|---|
| Customer ordering | On / Off | Off |
| **How does a new table start ordering?** | **Staff accept the first order** / Automatic by location / Pay first (coming later) | Staff accept |
| Who can send **later** orders for a table (the captain always sends the first) | Anyone at the table / Only the person who started it | Anyone at the table |
| **This is my restaurant's location** (needed only for location features) | A button: "Stand in your restaurant and tap here"; shows the reported accuracy and a map to **confirm or move the pin** | not set |
| Area around the restaurant (location features) | Small (60 m) / Normal (150 m) / Large (300 m) | Normal |
| Show staff if the phone is at the restaurant | On / Off | Off |
| If someone's location cannot be confirmed (location mode) | Ask me / Do not allow | Ask me |
| Separate bar | On / Off, then "Which categories does the bar make?" | Off |
| Combine orders for the kitchen | Off / 5 / 10 / 15 minutes | 5 minutes |
| Pause customer ordering | One big switch | Off |
| Advanced (hidden) | idle time, draft expiry, undo time, large-order size, request expiry, grace period for unknown location, owner reminder times | proposed defaults |

Restaurant Wi-Fi is not offered in the first release (section 7.2).

### 9.4 Menu setup additions

- Each category gets a **Station** dropdown (Kitchen or Bar). New categories default from the template type (beverage templates default to Bar, only if separate bar is on).
- Each item has an optional **Station override** (for example Irish coffee, ice cream).
- The availability toggle is renamed **Sold out / Available** (today it says Unavailable).

### 9.5 Rules for the staff screens (busy, not technical)

The staff screens must remove work, not add it. These are requirements, not suggestions:

1. **One obvious action per card.** Every ticket and table card has one primary button, large (at least 56 px high on kitchen and bar screens, 48 px elsewhere). No menus deeper than one level.
2. **Three colours for status, used everywhere:** grey nothing to do, green fine, orange needs you. No other colour carries meaning.
3. **Sorted by age.** The oldest waiting item is always first; nothing jumps around under the finger. New items appear at the end of their column with a short highlight.
4. **Undo instead of "Are you sure".** Actions apply at once and show an Undo for 10 seconds. Confirmations are only for destructive steps (close unpaid, cancel a started line).
5. **Sound, vibration and an alarm that repeats until acknowledged**, and later push as well. A new order, a request and a bill request each have a different sound. If nobody taps within 60 seconds the alarm repeats, so a missed notification is not lost. A visible badge counts unacknowledged items. **Request alarms repeat at most 3 times per card**, then a silent badge stays, so a flood cannot keep the owner's phone ringing (section 7.5).
6. **Always on.** The staff screen can be installed on the phone's home screen, keeps the screen awake while open, and shows a clear banner when the connection drops and when it returns. Missed items are reloaded on reconnect.
7. **Short words and icons.** No acronyms. The same words as the customer sees ("Sent", "Preparing", "Ready", "Served").
8. **Never block service.** If the live connection fails, the screen falls back to refreshing every 10 seconds rather than showing an error.
9. **Two staff devices never fight.** If two devices answer the same request, the first answer wins and the other sees "Already answered".
10. **Measure it.** Time from order to the first tap, and number of taps per order, are tracked in the pilot (sections 19 and 20) and must not get worse than the current flow.

### 9.6 Getting owners started

- A **three-step setup**: (1) choose how a new table starts, (2) choose whether there is a separate bar, (3) test. Everything else keeps its default. The location step appears only if a location feature is chosen.
- A **practice table**: a "Try it" button creates a pretend table and a pretend order labelled TEST. It goes to the kitchen and bar screens so the owner and staff can rehearse the whole flow, and it is never billed or counted in reports.
- A **one-page printed guide** for the counter and the kitchen, with the three colours and the three buttons.
- A walkthrough of 10 minutes per restaurant at the pilot.

---

## 10. Staff notifications (push, sound, alarm)

Decision D14 (answered): sound and push notifications, with a smooth experience. **Order of delivery (D26):** sound, vibration, the repeating alarm and the installable screen ship first (phase 8a); push comes after (phase 8b), because push is best effort and iPhones need a Home Screen install. Every notification is written to the **outbox** in the same transaction as the event (section 14.8), so a crash does not lose it.

| Channel | How it works | Limits |
|---|---|---|
| **Sound and vibration in the open app** | Plays when an event arrives; needs one tap after the page loads (the existing code already handles that). | Works only while the page is open |
| **Push notification** (phase 8b) | Standard web push through a service worker, sent from the server. Each staff device subscribes once. | iPhones and iPads need iOS 16.4 or later **and** the app added to the Home Screen; Android phones work in the browser. The device's battery saver may delay or drop pushes; push is "best effort" |
| **Alarm until acknowledged** | An unacknowledged order or request repeats its sound every 60 seconds and keeps its badge until someone taps it. | Needs the page open; push covers the closed phone |
| **Screen kept awake** | The screen stays on while the staff screen is open. | Supported on current Android and recent iPhones |

Who is notified of what:

| Event | Notified |
|---|---|
| New lines for kitchen or bar | that station (and the owner's "All" view) |
| New combined batch | that station |
| A request: a table wants to order, a join the captain did not answer, a large order, location, takeover | owner |
| Bill asked for | owner |
| Items Ready | owner ("To serve") |
| A session's first order | owner (silent badge with the undo, section 7.5) |

Because push cannot be guaranteed, **the app screen with sound and the repeating alarm stays the primary channel** and push is the backup for a locked phone.

---

## 11. Sold out (requirement 2)

Most of this exists (F7). The gaps are the label, the server check, and the delay.

### 11.1 Behaviour

- Customer menu: an unavailable item shows a clear **Sold out** badge on the card and in the item sheet, the price is greyed, the Add button is disabled. The item stays visible (customers learn it exists) and sorts after available items in its category.
- The owner toggle says **Sold out / Available**. **An item stays sold out until the owner sets it back** (decision D10, answered). There is no automatic reset.
- Kitchen and bar can mark an item sold out directly from a ticket (one tap), for their own station's items; only the owner can set it back to available (proposed, to be confirmed in D10).
- Staff ordering also stops offering sold-out items (it already hides them in search) and now the server rejects them too.

### 11.2 Propagation

The menu page is cached for 900 seconds (F9). Sold-out state must not be stale for ordering:

- The page stays cached for static content (names, photos, prices), but **availability is fetched live** from a tiny uncached endpoint (`GET /api/t/<token>/availability`, returns only the ids of sold-out items). It is requested on page load and every 20 seconds while the page is visible (checked-in screens use the live stream).
- The endpoint keeps a **short per-restaurant cache** (about 5 seconds) that the sold-out toggle invalidates, so many open menus do not each hit the database, while the 30-second screen target still holds.
- Toggling sold out also calls the existing menu-cache invalidation so the cached page refreshes promptly.
- **The server check at submission is the real guard.** It is authoritative and uncached, and runs again when an order is accepted. The live endpoint only makes the screen honest.

### 11.3 Basket race

If an item sells out while it is in the basket: the submission fails with a 409 listing the sold-out lines, the list marks them, and the customer sends the rest. If the item sells out **after** the order was accepted (kitchen ran out): the kitchen cancels that line with a reason (8.2).

---

## 12. Kitchen and bar routing (requirement 4)

### 12.1 Model

- Setting `separate_bar` per restaurant (default **off**: everything goes to the kitchen).
- `menu_categories.station` (kitchen or bar, default kitchen) and optional `menu_items.station` override.
- **Effective station of a line** = if `separate_bar` is off then `kitchen`, else the item's override, else its category's station.
- The effective station is **copied onto the line when it is placed** (like the existing name and price snapshot), so a later menu change does not move work that is already in a queue.

### 12.2 Defaults

Template categories are already typed food or beverage in code (F14), so they give a starting value. Custom categories (Old Factory has Whiskey, Beer, Hot Beverages, In-House Ice Cream and so on) are chosen by the owner in Menu Setup, with a one-time prompt when `separate_bar` is switched on: "Which categories does the bar make?" with the likely drink categories pre-ticked. Hot drinks (tea, coffee) and ice cream are the usual disagreements, which is exactly why the category setting and the item override both exist.

### 12.3 Mixed orders

One submission with a burger and a beer creates one tab, two lines with different stations. The kitchen ticket shows the burger, the bar ticket shows the beer. Statuses are per line. The customers see both lines in one list; the table's order is complete only when every line is served. Drinks may be ready before food: that is normal and visible.

### 12.4 Notifications

A station only gets sound and badge counts for its own lines. A drinks-only order does not ring the kitchen. The owner "All" view gets everything.

### 12.5 Changing the setting mid-service

Switching `separate_bar` or moving a category only affects **new** lines. The settings page offers a "Re-route open lines" action for the case where the owner flips the switch during service. If separate bar is on but nobody is logged in at the bar, lines stay visible in the owner view with a warning after 5 minutes of no pickup.

---

## 13. Bulk consolidation (requirement 3)

### 13.1 What it means

Consolidation shows the kitchen **one combined prep list per time window** across tables, for example "Pork Momo, Regular: 7 portions (T1 x2, T4 x3, T9 x2)", and notifies the kitchen when a batch is ready to start. It is a **view and a notification, never a delay**: orders reach the kitchen immediately and are not held back (decision D5, answered).

### 13.2 Window (decision D6, answered)

`batch_window_minutes` per restaurant: **5 minutes** by default, with Off, 10 and 15 as other choices. A **rolling window**: the window opens when the first unbatched line for a station arrives and closes after N minutes. Lines placed in that time belong to the batch. A line placed after the close opens the next batch. The kitchen can press **Send now** to close early.

Why rolling and not clock-aligned (every :00, :05): a rolling window never splits a table's rush across a clock boundary and never produces empty windows at quiet times.

### 13.3 Two views, one source of truth

| View | Purpose |
|---|---|
| **Tickets** (by table) | What each table ordered; lines appear immediately (no hold); status per line |
| **Prep list** (by batch) | Combined counts per item and size, with the tables behind each number; batch header "12:10 to 12:15, 18 portions, 6 dishes, 7 tables" |

Both read the same lines. The prep list is computed by a query that groups lines by item, size and note; **notes keep lines separate in the count when they differ** ("no onions" is not merged with plain).

### 13.4 Actions

- **Start batch** and **Mark all ready**: bulk actions that update every line in the batch, one by one, so each table still gets correct per-line status. There is no "partial allocation" magic: partially ready batches use per-line actions.
- A line cancelled after the batch notification updates the counts and sends a small notice ("minus 1 Pork Momo, T4").

### 13.5 Notification

Batch close raises a sound (and later a push notification) on the station screen (section 10). The decision "who wins" for closing a batch is made **in the database** (`UPDATE ... WHERE status = 'open' AND closes_at <= now() RETURNING id`), so two server instances elect only one closer. That statement does not by itself guarantee one delivery, so the close and its **outbox row are written in the same transaction** and the scheduler's worker delivers it with retries; screens hide duplicates by event id (section 14.8). The scheduler's `tick` is what closes a batch when no request arrives.

### 13.6 Interaction with stations

Batches are per station. A bar batch and a kitchen batch from the same minute are separate.

---

## 14. Data model, API, realtime, scheduler and cutover

All SQL below is a **sketch** to make the plan concrete. Final names and constraints are decided in the implementing PRs, and constraint names must be read from the database before each migration is written. New files continue the numbering in `db/local/` (next is 013).

### 14.1 Settings and menu

```sql
-- 013_business_settings.sql
CREATE TABLE public.business_settings (
  business_id uuid PRIMARY KEY REFERENCES public.business_information(id) ON DELETE CASCADE,
  customer_ordering_enabled boolean NOT NULL DEFAULT false,
  ordering_paused boolean NOT NULL DEFAULT false,
  table_start_mode text NOT NULL DEFAULT 'staff_accept'
    CHECK (table_start_mode IN ('staff_accept','location_auto','pay_first')),
  who_can_send text NOT NULL DEFAULT 'anyone' CHECK (who_can_send IN ('anyone','captain')),   -- applies after the first order; the first order is always sent by the captain
  location_hint_enabled boolean NOT NULL DEFAULT false,
  location_lat numeric(9,6),
  location_lng numeric(9,6),
  location_accuracy_m integer,                           -- shown to the owner when the pin is set
  location_radius_m integer NOT NULL DEFAULT 150 CHECK (location_radius_m BETWEEN 30 AND 1000),
  unknown_location_policy text NOT NULL DEFAULT 'ask_owner'
    CHECK (unknown_location_policy IN ('ask_owner','block')),
  unknown_location_grace_minutes integer NOT NULL DEFAULT 0 CHECK (unknown_location_grace_minutes BETWEEN 0 AND 30),
  request_expiry_minutes integer NOT NULL DEFAULT 5,
  undo_seconds integer NOT NULL DEFAULT 10 CHECK (undo_seconds BETWEEN 5 AND 15),   -- customer undo after Send, Decline undo, staff undo
  draft_idle_minutes integer NOT NULL DEFAULT 30,           -- a draft with no activity ends
  draft_max_minutes integer NOT NULL DEFAULT 60,            -- a draft whose first order was never accepted ends
  session_idle_minutes integer NOT NULL DEFAULT 120,
  empty_session_minutes integer NOT NULL DEFAULT 10,       -- "empty" (open sessions) = no non-cancelled lines
  empty_session_max_minutes integer NOT NULL DEFAULT 30,
  large_order_lines integer NOT NULL DEFAULT 15,
  large_order_quantity integer NOT NULL DEFAULT 60,
  large_order_value numeric NOT NULL DEFAULT 5000,
  separate_bar boolean NOT NULL DEFAULT false,
  batch_window_minutes integer NOT NULL DEFAULT 5,        -- 0 = off
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- 'pay_first' is reserved in the enum but cannot be chosen until a payment confirmation source exists (D20)
  CONSTRAINT pay_first_not_available CHECK (table_start_mode <> 'pay_first'),
  CONSTRAINT location_features_need_location CHECK (
    NOT customer_ordering_enabled
    OR NOT (table_start_mode = 'location_auto' OR location_hint_enabled)
    OR (location_lat IS NOT NULL AND location_lng IS NOT NULL))
);
-- The migration also inserts one default row for every existing business; the business setup flow
-- inserts one for each new business. Code treats a missing row as "all defaults".

-- 014_menu_stations.sql
ALTER TABLE public.menu_categories
  ADD COLUMN station text NOT NULL DEFAULT 'kitchen' CHECK (station IN ('kitchen','bar'));
ALTER TABLE public.menu_items
  ADD COLUMN station text CHECK (station IN ('kitchen','bar'));   -- null = use the category
```

The database refuses to turn a location feature on until the location is set. The owner sets the location by standing in the restaurant; the page shows the reported accuracy and a map (Leaflet is already a dependency) so the owner can confirm or move the pin.

### 14.2 Order lines move into a table (decision D7, agreed by the reviewers)

Today lines are a JSON array (F3) updated by read, change, write (F11). With customers and three kinds of staff changing the same order at once, that loses updates, and per-station and per-batch queries on JSON are awkward. All three reviewers agree this should be done before the cutover, and that the lost-update fix helps everyone today, so phases 1 and 3 ship first (section 16).

```sql
-- 015_order_items.sql
ALTER TABLE public.orders ADD CONSTRAINT orders_id_business_uk UNIQUE (id, business_id);

CREATE TABLE public.order_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  order_id uuid,                                         -- null while held
  session_id uuid,                                       -- null for staff-placed
  actor_device_id uuid,                                  -- a customer's device ...
  actor_user_id uuid REFERENCES public.users(id),        -- ... or a staff user
  source text NOT NULL CHECK (source IN ('staff','customer')),
  status text NOT NULL CHECK (status IN ('held','accepted','rejected','cancelled')),
  client_request_id text NOT NULL CHECK (length(client_request_id) BETWEEN 8 AND 64),
  payload_hash text NOT NULL,                            -- same key with different content is refused
  is_test boolean NOT NULL DEFAULT false,                -- practice table orders
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by uuid REFERENCES public.users(id),
  FOREIGN KEY (order_id, business_id) REFERENCES public.orders (id, business_id),
  CONSTRAINT exactly_one_actor CHECK ((actor_device_id IS NOT NULL) <> (actor_user_id IS NOT NULL)),
  UNIQUE (id, business_id)
);
-- Separate request-id namespaces: one per customer device, one per staff user within a restaurant.
CREATE UNIQUE INDEX order_submissions_customer_request
  ON public.order_submissions (actor_device_id, client_request_id) WHERE actor_device_id IS NOT NULL;
CREATE UNIQUE INDEX order_submissions_staff_request
  ON public.order_submissions (business_id, actor_user_id, client_request_id) WHERE actor_user_id IS NOT NULL;

CREATE TABLE public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),         -- a fresh UUID for every line, including imported ones
  legacy_line_id text,                                   -- the old "line-<time>-<random>" id, kept for traceability; null if the old line had none
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  order_id uuid,
  submission_id uuid NOT NULL,
  menu_item_id uuid NOT NULL,                            -- no foreign key on purpose: snapshots must survive menu deletion
  size_id uuid NOT NULL,
  item_name text NOT NULL, size_name text NOT NULL,      -- snapshots, as today
  unit_price numeric NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  subtotal numeric GENERATED ALWAYS AS (unit_price * quantity) STORED,
  station text NOT NULL CHECK (station IN ('kitchen','bar')),
  note text,
  -- No name is stored on a line (revision 9): a name lives only in table_session_devices.nickname and is deleted when the session closes (8.3, T24).
  added_by_device_id uuid,                               -- who added the line, independent of who pressed Send; no foreign key on purpose,
                                                         -- so pruning old devices never deletes billed history; cancel rights use this id
  status text NOT NULL CHECK (status IN
    ('held','pending','preparing','ready','served','cancelled')),
  batch_id uuid,
  placed_at timestamptz NOT NULL DEFAULT now(),
  preparing_started_at timestamptz, ready_at timestamptz,
  served_at timestamptz, cancelled_at timestamptz,
  cancelled_by uuid, cancel_reason text,
  FOREIGN KEY (order_id, business_id) REFERENCES public.orders (id, business_id) ON DELETE CASCADE,
  FOREIGN KEY (submission_id, business_id) REFERENCES public.order_submissions (id, business_id)
);
CREATE INDEX order_items_business_station_status_idx ON public.order_items (business_id, station, status);
CREATE INDEX order_items_order_idx ON public.order_items (order_id);
```

`held` means "waiting for the owner": such lines are not visible to the kitchen and are not in the bill. Every restaurant table carries `business_id`, and the composite foreign keys make it impossible for a line to point at another restaurant's order. Tests try cross-restaurant access either way (S28).

**Idempotency.** A repeat of the same key **and the same content** returns the first result; the same key with a different content hash is refused with 409. Staff and customers are in separate scopes, and a missing key is refused (no nullable keys).

**Transactions.** One short transaction per action: lock the order row (`SELECT ... FOR UPDATE`), change the lines, write an outbox row (section 14.8), commit. **No push or network call happens while a row is locked**, because the connection pool has 10 connections.

What it buys: per-line row locking (no lost updates), cheap tenant-scoped station and batch queries, `ready_at` and cancel history, and room for per-line notes and per-line cancellation reasons.

How it ships safely (before and after go-live, and why phase 3 must land before the cutover) is in section 14.9.

What it costs: the roughly 10 files that read the line shape (F16) change; receipts and payment maths must be re-checked; the cutover import converts existing JSON lines into rows. The importer test compares **every historic order's total** before and after the conversion.

**Fallback if rejected:** keep JSON, add `SELECT ... FOR UPDATE` on the order row inside a transaction for every line change, and add `station`, `note`, `ready_at`, `batch_id` to each JSON line. It works but station and batch queries stay awkward and every line change rewrites the whole order.

`orders` keeps being the tab (one open per table, unique index stays). Totals are computed server-side from accepted, non-cancelled lines using the rates read from `business_information`.

### 14.3 Sessions, members, requests, basket, audit, batches

```sql
-- 016_table_sessions.sql
CREATE TABLE public.table_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  table_id uuid NOT NULL REFERENCES public.restaurant_tables(id),
  status text NOT NULL CHECK (status IN ('draft','awaiting_staff','open','closed')),
  start_mode text NOT NULL CHECK (start_mode IN ('staff_accept','location_auto')),
  captain_device_id uuid,
  bill_requested_at timestamptz,
  first_sent_at timestamptz,
  is_test boolean NOT NULL DEFAULT false,          -- practice table
  opened_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),   -- idle and empty expiry are computed from this and the settings
  closed_at timestamptz,
  close_reason text CHECK (close_reason IN
    ('paid','owner_closed','owner_reset','idle','empty_timeout','table_replaced','unpaid_walkout','nobody_there','draft_ended','declined')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX table_sessions_one_live_per_table
  ON public.table_sessions (table_id) WHERE status IN ('draft','awaiting_staff','open');

CREATE TABLE public.table_session_devices (        -- a browser, before and after it is admitted
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  table_id uuid NOT NULL REFERENCES public.restaurant_tables(id),
  session_id uuid REFERENCES public.table_sessions(id) ON DELETE CASCADE,   -- null while only a requester
  token_hash text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('captain','member','visitor','removed')),
  blocked_until timestamptz,                       -- declined, undone or removed: blocked for the day
  nickname text,                                   -- required for members; the ONLY place a name is stored; set to NULL when the session closes (8.3)
  guest_number integer,                            -- "Guest 3": join-order number within the session, shown to staff and on the member's own phone; not personal data
  verified_by text CHECK (verified_by IN ('owner','captain','draft_start','location')),
  location_result text CHECK (location_result IN ('near','away','unknown')),   -- no coordinates, ever
  distance_bucket text,                            -- '0-50', '50-150', '150-300', 'over-300'
  joined_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.table_access_requests (        -- every question to the owner (or captain), section 7.5
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  table_id uuid NOT NULL REFERENCES public.restaurant_tables(id),
  session_id uuid REFERENCES public.table_sessions(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.table_session_devices(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN
    ('first_order','join','unknown_location','large_order','far_send','takeover','resume')),
  submission_id uuid,                              -- the held order, if any
  payload_hash text NOT NULL,                      -- an approval applies to exactly this content
  status text NOT NULL CHECK (status IN ('pending','approved','declined','expired','cancelled')),
  expires_at timestamptz NOT NULL,                 -- now() + request_expiry_minutes
  decided_by uuid REFERENCES public.users(id),
  decided_by_device uuid,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- First answer wins: decide with  UPDATE ... WHERE id = $1 AND status = 'pending' AND expires_at > now()
-- and treat zero rows updated as "already answered or expired".
CREATE INDEX table_access_requests_pending_idx
  ON public.table_access_requests (business_id, status, expires_at) WHERE status = 'pending';

CREATE TABLE public.basket_items (                 -- the shared, unsent list
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  session_id uuid REFERENCES public.table_sessions(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.table_session_devices(id) ON DELETE CASCADE,
  menu_item_id uuid NOT NULL, size_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  note text,
  version integer NOT NULL DEFAULT 1,              -- bumped on every change to the row
  consumed_by_submission_id uuid,                  -- set when a send takes this row; a row can be consumed only once
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- The list lives with its draft or session and is deleted with it (a draft that ends, is declined or is reset
-- deletes its list). Consumed rows are kept only for the "already sent" answer while the session lives.
-- The 10-second Undo of a submission returns its rows: consumed_by_submission_id = NULL, consumed_at = NULL,
-- version = version + 1 (so a stale send naming the old version is refused). Cancelling one sent line does not.
-- A send names the exact rows and versions the customer reviewed and consumes them in one statement:
--   UPDATE basket_items SET consumed_by_submission_id = $s, consumed_at = now()
--   WHERE session_id = $session AND consumed_by_submission_id IS NULL AND (id, version) IN (...reviewed pairs...)
-- If the number of rows updated is smaller than the number named, nothing is saved (see section 8.2).

CREATE TABLE public.table_session_events (        -- audit
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL, session_id uuid, actor_user_id uuid, device_id uuid,
  kind text NOT NULL,   -- requested, accepted, declined, joined, captain_changed, removed, sent, held, undone, closed, reset ...
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,       -- never contains coordinates or names
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 017_batches.sql
CREATE TABLE public.batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  station text NOT NULL CHECK (station IN ('kitchen','bar')),
  status text NOT NULL CHECK (status IN ('open','sent','done')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  closes_at timestamptz NOT NULL,
  closed_at timestamptz
);
CREATE UNIQUE INDEX batches_one_open_per_station
  ON public.batches (business_id, station) WHERE status = 'open';
```

Each request selects its table-specific cookie and checks `table_session_devices` by `token_hash` against the requested table. This isolates memberships rather than limiting a browser to one table. Idle and empty expiry are computed on read (`now() > last_activity_at + minutes`), so changing a setting takes effect at once, and the scheduler (section 14.8) only does the follow-up work (closing, notifying).

**Closing a session clears its names.** Every code path that sets `table_sessions.status = 'closed'` (paid, owner closed or reset, idle, empty timeout, table replaced, declined, draft ended, and an **expired** session closed by the Add endpoint) also runs `UPDATE table_session_devices SET nickname = NULL WHERE session_id = $1` **in the same transaction**; one function does both, so no close path can forget it. **Expiry is checked on read:** customer endpoints return nothing (no names, no list) for a session whose idle, draft or empty limit has passed, and the Add endpoint calls that same close function for an expired live session before it inserts a draft, so a late scheduler tick cannot leave names behind or block a new draft. Staff queries select explicit columns and never `nickname`; the customer pre-join screen reads only "does this table have a live session". S44 searches every staff, kitchen, bar, waiter, receipt, analytics and audit response for a name, S45 checks every close reason including a late tick, and S49 checks the pre-join responses.

### 14.4 Roles, rate limits, write-off, push

```sql
-- 018_roles.sql
-- The waiter role is kept (decision D17); the role check only gains 'bar'.
-- The migration may be applied early, but NO 'bar' user may be created until phase 2a is live and is the
-- rollback target (section 14.9, D30): the old code does not deny an unknown role everywhere (F18).
ALTER TABLE public.user_profiles DROP CONSTRAINT user_profiles_role_check;
ALTER TABLE public.user_profiles ADD CONSTRAINT user_profiles_role_check
  CHECK (role IN ('super-admin','restaurant-owner','waiter','kitchen','bar'));

-- 019_rate_limit_kinds.sql   (extends the CHECK in 010_auth_attempts.sql)
-- add: 'table_request_device', 'table_request_business', 'customer_send_device', 'ip_backstop'

-- 020_order_write_off.sql   (lets the owner clear an unpaid tab so the next party can order, section 7.4)
-- Apply early if wanted, but write 'written_off' only once phase 2a is live and is the rollback target:
-- the old payment actions refuse only 'completed' and could complete a written-off order (F18, D30).
-- orders.payment_status: ('pending','completed')  ->  ('pending','completed','written_off')
-- plus written_off_at, written_off_by, write_off_reason on orders
-- (an empty tab, section 7.4, is closed as written_off with reason 'empty' and total 0)

-- 021_push_subscriptions.sql   (phase 8b, after sound and alarm have shipped)
CREATE TABLE public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL, auth text NOT NULL,
  station text CHECK (station IN ('kitchen','bar')),     -- null = owner (all events)
  created_at timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz
);
```

(`written_off` orders are excluded from revenue, receipts and payment history, and shown separately in reports. The seed and the importer need the new value in their checks.)

Push needs three new server settings (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`), a small service worker, a library such as `web-push`, and HTTPS.

### 14.5 Customer endpoints (all authenticate themselves, F15)

| Endpoint | Purpose |
|---|---|
| `POST /api/t/[token]/draft` | The first Add at a table with no session: starts the draft (a name is required) and returns the cookie and the captain role. Scanning alone never calls it. |
| `POST /api/t/[token]/request` | Staff accept: the **captain's** first Send of a table (the reviewed list rows and versions, `client_request_id`, optional position when the hint is on). Returns "waiting for staff" or the result. |
| `POST /api/t/[token]/checkin` | Location mode: check in with the optional position and accuracy; returns the role (captain, waiting to join, waiting for owner, refused). |
| `POST /api/t/[token]/join` | Ask to join (a name is required; triggered by the first Add at a table that has a session, section 7.3); the captain taps Allow. |
| `GET  /api/table-session` | State: role, members (with their names, **only here and only to members of that session**), the shared list, the table's lines and statuses. |
| `PUT  /api/table-session/basket` | Add, change or remove list lines. A member may change only their own lines; the captain any. |
| `POST /api/table-session/send` | Place the order (the first order only by the captain; later orders by anyone or only the captain, per the setting). Required `client_request_id`; atomic. The body names the reviewed list rows and versions, which are consumed once (section 8.2); already-consumed rows return the earlier result. |
| `POST /api/table-session/join-requests/[id]/respond` | The captain allows or declines a join. |
| `POST /api/table-session/captain/request` and `.../respond` | A guest asks for the role; the captain allows or declines; the owner is asked after 60 seconds. |
| `POST /api/table-session/members/[id]/remove` | The captain (or the owner) removes a member. |
| `POST /api/table-session/lines/[id]/cancel` | Cancel a line while it is still Sent. Allowed for the device that added the line (`added_by_device_id`) and for the captain. |
| `POST /api/table-session/bill` | Ask for the bill, or withdraw the request. |
| `GET  /api/table-session/stream` | SSE for this session only (its own table's list, lines and roles). |
| `GET  /api/t/[token]/availability` | Sold-out item ids. Public, tiny, with a short per-restaurant cache that the sold-out toggle invalidates. |

Owner actions are server actions in the existing style (return `{ success, data?, error? }`): Accept or Decline a request, undo "Nobody at this table", reset, close (paid or unpaid), assign captain, allow a join, set location, set sold out or available, set station status, serve, close batch, update settings, create practice table. A waiter may move a table and place orders as today.

### 14.6 Realtime

- The order trigger from `005_order_notify.sql` is extended (ids only) to fire for `order_items`, `table_sessions`, `table_access_requests`, `basket_items` and `table_session_devices`.
- Staff SSE gets an optional `station` filter and a `sessions` channel; the owner gets all.
- The **customer** SSE is new and scoped by the session cookie to that table's list, lines and roles. It never carries other tables' data.
- Missed events are covered by refetch on reconnect (as today). Customer screens also refetch every 30 seconds while visible. Visible events carry an id and the screen **hides duplicates by that id**, because delivery is at least once (section 14.8).
- All of this needs the single long-lived Node process we already require; with more than one instance the `LISTEN` fan-out is per process, so batch decisions, request answers, handover and expiry are made in SQL (principle 11).

### 14.7 Files that will change (approximate)

`db/local/*` (new migrations and seed), `proxy.ts` (roles), `lib/actions/order/actions.ts` (split into a shared order service used by the owner, a waiter and customers), `lib/actions/payment/actions.ts`, `lib/actions/analytics/actions.ts`, `lib/actions/employee/actions.ts` and employee screens (new role), `lib/types/order.ts`, `components/order/*` (status dropdown, summary, payment dialog), `app/t/[token]/*` (My list, Our order, join, status UI), `app/owner-dashboard/*` (tables, kitchen, bar, settings, practice table), `components/menu-setup/*` (station, sold out), `lib/realtime/*`, `lib/auth/rate-limit.ts` (trusted client IP, new kinds), new `lib/table-session/*`, `lib/location/*`, `lib/jobs/*`, `lib/push/*`, `app/api/table-session/*`, `app/api/internal/tick`, a service worker and web manifest for the staff screens, the cleanup endpoint, and `docs/data-migration-runbook.md`.

### 14.8 Scheduler, notification outbox, trusted IP and cutover

**A scheduler is needed.** Database timestamps decide *what is due*, but nothing executes work when no request arrives. Batch close, request expiry, unattended-bar warnings (E30) and draft expiry (E56), alarm repeats and push delivery need a runner. The existing cleanup schedule (`docs/data-migration-runbook.md`) is daily, which is far too slow.

- **Runner:** a timer on the VPS (cron or a systemd timer) calls `POST /api/internal/tick` every minute with `Authorization: Bearer $CRON_SECRET`. The endpoint compares the secret in constant time, is not exposed to the public internet beyond that secret (or is bound to localhost). Overlapping ticks must not run the same work twice: the tick uses **`pg_try_advisory_xact_lock`** (a transaction-level lock, because a session-level advisory lock on a pooled connection can leak or be released from a different connection), and only for the **short claim step** below. The actual work and any network call happen outside that transaction.
- **Jobs in a tick** (each idempotent): close due batches, expire requests, expire sessions (idle, empty), raise reminders, deliver the outbox. The daily cleanup stays separate. A failed job is logged and retried on the next tick.
- Decisions stay in SQL, as before; the tick only triggers them.

**Notification outbox.** An atomic `UPDATE ... RETURNING` elects exactly one closer for a batch, but it does not guarantee a push is sent exactly once: a process can crash after committing the close and before sending, or after sending and before recording success. Therefore:

```sql
-- 022_notification_outbox.sql
CREATE TABLE public.notification_outbox (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  kind text NOT NULL,                              -- new_lines, batch_ready, request, bill, ready_to_serve ...
  station text CHECK (station IN ('kitchen','bar')),
  payload jsonb NOT NULL,                          -- ids only, never coordinates
  dedupe_key text NOT NULL UNIQUE,                 -- also the event id the screen uses to hide duplicates
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
```

- The row is **written in the same transaction** as the state change (the batch close, the new request, the new order).
- **The worker uses a lease, not a long lock.** One short statement claims due rows and pushes their `next_attempt_at` into the future: `UPDATE notification_outbox SET next_attempt_at = now() + interval '2 minutes', attempts = attempts + 1 WHERE id IN (SELECT id FROM notification_outbox WHERE status = 'pending' AND next_attempt_at <= now() ORDER BY id LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING *`. The row lock lives only for that statement. The worker then **sends (screen broadcast and push) outside any transaction**, and afterwards marks the row `sent`. If the process crashes after claiming, the lease simply runs out and the row is picked up again, so the push call never happens inside a row lock and never holds one of the 10 pool connections while it waits. Failures retry with backoff.
- **A slow worker must not outlive its lease unnoticed.** The batch is small (20 rows), every send has a **10-second timeout**, so a batch normally finishes well inside the 2-minute lease. The completion and retry updates are **conditioned on the claim generation** (`WHERE id = $1 AND attempts = $claimed_attempts`), so a worker that is still running after its lease expired and another tick reclaimed the row cannot overwrite the newer claim. Delivery is therefore **at least once**, never exactly once: a live slow worker and a crashed worker can both lead to a duplicate, which the screens hide by event id.
- Screens **deduplicate visible events by `dedupe_key`**. Push is described as **best effort**: at least once to our own screens, and no promise of exactly-once delivery to an external push service.
- A crash and restart is part of the tests (S29).

**Trusted client IP.** `clientIp()` in `lib/auth/rate-limit.ts` L18 to L23 takes the first `X-Forwarded-For` entry and falls back to `X-Real-IP`. Whether that can be forged depends on what the edge overwrites and whether callers can reach the application directly; some proxy setups append to an incoming value instead of replacing it. Therefore:
- **What the merged deploy (PR #28, `f0a6f37`) gives us.** `deploy/Caddyfile` uses a plain `reverse_proxy app:3000`, and in `deploy/docker-compose.app.yml` only the Caddy container publishes ports; the app container has none and is reachable only through Caddy on the shared `tohzawasho` network. Caddy's documented default (since version 2.5, when no `trusted_proxies` is configured) is to ignore an `X-Forwarded-For` sent by an untrusted client and to set its own to the connecting address. So with this setup **the first `X-Forwarded-For` entry that `clientIp()` already reads should be trustworthy**, and we do not need a custom `X-Real-IP` header on the VPS. **This is a documented default, not something we have tested**: test S24 must confirm it on the real compose stack before any rule relies on it.
- The conditions that keep it true are written into the runbook and must not change silently: (a) no `trusted_proxies` in the Caddyfile unless a CDN is put in front, (b) no published port on the app container, (c) the app is never reached around Caddy, **and no other container ever joins the shared external `tohzawasho` network**, because a container on it could reach `app:3000` directly and forge the header, (d) the app sees the **real client address**, which Docker's port publishing can hide in some setups (S24 checks IPv4 and IPv6). If every client appeared as the Docker gateway address, the per-restaurant IP backstop would throttle the whole restaurant, so the startup check also refuses to enable IP-keyed limits when the address it sees is the gateway's. **If a CDN is added later**, Caddy must trust that CDN's address ranges and the plan must read the client address the way the CDN documents, then S24 is re-run.
- The setting `TRUSTED_IP_HEADER` stays as a safety switch (default `x-forwarded-for`, first entry, behind our Caddy). If the setting is missing or the startup check fails, IP-keyed features are disabled. IP is **never used to prove presence**. Test S24 sends forged forwarding headers through the intended proxy chain.

**Cutover (production, coordinated with Hemanthlepcha).** A write freeze stops new writes but does not settle unpaid tabs, so a frozen database can still contain open orders.
- **Decision D23 (proposed): drain before export.** Staff pay or write off every unpaid tab before the export, and a **preflight check** (`pending` orders = 0) must pass. If it fails, **the cutover stops** and the importer refuses to run.
- **Importer ID mapping (D28).** Existing line ids cannot be reused as primary keys: `createOrderLineId()` returns `line-<timestamp>-<random>`, which is not a UUID, and `line_id` is optional, so older lines may have none. The importer gives **every line a fresh UUID** and stores the old identifier in `legacy_line_id` (null when there was none). Draining unpaid tabs does not remove the historic orders that still need converting, so this applies to all of them. References to old line ids exist only in item status updates and in receipt lines; payments refer to items through `selection_id`, `menu_item_id` and `size_id`, not `line_id`, so there is nothing in `payments.participants_json` to remap, and the importer test checks that.
- The importer test compares **every historic order's total and line count** before and after, with fixtures that include a current `line-...` id, a missing id and an order with several identical lines, and it verifies that the insert succeeded for each.
- Waiter accounts are imported unchanged; every new column has a default.

### 14.9 Migrations and deploys (decision D29)

How deploys work now (PR #28): `deploy.sh` takes a database backup, applies each new file in `db/local/` in its own transaction (tracked in `schema_migrations`, **forward only**), and only then starts the new app. That has two consequences for every migration in this plan:
- **The old app keeps running against the new schema** for the minutes between "migration applied" and "new app healthy".
- **A rollback restores the old app, not the old schema.** If the new app is unhealthy, the previous app version has to keep working on the schema as it now is.

**The rule: expand, then contract.**
- **Expand (safe in one release):** add tables, add columns with defaults or nullable, widen a `CHECK` or enum, add indexes. The previous app version must still run correctly after the migration.
- **Contract (a later release, a separate migration file):** drop or rename a column or table, narrow a constraint, change what a value means. It is only shipped after the new code has been live and stable, and the pre-deploy dump taken by `deploy.sh` is the restore point, because a rollback after a contract step is not possible.
- Never ship the contract step in the same deploy as the code that stops needing the old shape.
- Write migrations to be re-runnable where possible (`IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`).

**How each migration in this plan is classified:**

| File | What it does | Class |
|---|---|---|
| 013 `business_settings` | New table, new rows with defaults | Expand, safe |
| 014 menu stations | New columns with defaults | Expand, safe |
| 015 `order_items`, `order_submissions` | New tables; the JSON `orders.items` column stays | Expand, safe. **Switching reads and writes to the new tables is a code change and follows the sequence below** |
| 016 sessions, devices, requests, basket | New tables | Expand, safe |
| 017 batches | New table | Expand, safe |
| 018 roles | Widens the role `CHECK` with `bar` | **Schema expand is safe; creating `bar` users is not, until phase 2a is live.** The old code does not fail closed for an unknown role: `getCurrentUserContext()` resolves a business for any role and `completePayment` and `recordPayment` have no role check (F18). Only `updateItemStatus` has a strict guard |
| 019 rate-limit kinds | Widens a `CHECK` | Expand, safe |
| 020 `written_off` | Widens `payment_status`, adds columns | **Schema expand is safe; writing `written_off` is not, until phase 2a is live.** The old `completePayment` and `recordPayment` refuse only `completed`, so after a rollback they could turn a written-off order into `completed`, a change to financial state and not only a wrong display |
| 021 push, 022 outbox | New tables | Expand, safe |

**Order lines (phase 3), before and after go-live.**
- **Before the production go-live** (the VPS holds test data only and the importer converts the real data once at the cutover): the new tables and the code that uses them can ship together, because there is no live data and no old app to keep running. This is why phase 3 must land **before** the cutover.
- **After go-live**, a change of the same size follows four releases, and **both representations stay in step until the release that is the rollback target also reads the rows**: (1) **expand and dual-write**: create the tables, run an idempotent backfill, and the new app writes **both** the JSON column and the rows, still reading JSON; (2) **verify and switch reads**: a check compares every order's JSON totals with its rows, then the app reads from the rows **while still writing both**; (3) **stop JSON writes** only once the release it would roll back to also reads the rows; (4) **contract**: a later migration drops or ignores the JSON column once no rollback target uses it. Why: `deploy.sh` rolls back only the app image, so if a release that had stopped writing JSON were rolled back, the previous app would read a JSON column that stopped receiving changes, show stale lines and could recalculate totals from them. Orders changed by the old app during release 1's short window are caught by running the backfill again before release 2.

**New roles and states: schema first, activation later (D30).** Widening a `CHECK` is safe, but the *records* it allows are not safe for a rollback app unless that app handles them. So:
- A **compatibility release (phase 2a)** goes first: every server mutation checks the caller's role against an allowlist (an unknown role gets nothing), and the payment actions accept only a `pending` order (`completed`, `written_off` and any future state are refused).
- **Only after phase 2a is live and is the rollback target** may the system create `bar` users (018) or write `written_off` (020). Until then the migrations may be applied, but nothing in the app uses the new values.
- The alternative, if phase 2a cannot come first, is to document that a rollback past the activating release is not allowed and to restore from the pre-deploy dump instead.

**Rollback target** means the release `deploy.sh` would restore if the new one is unhealthy (the previous image).

**A compatibility test guards the rule** (S42), at the **data** level and not only the schema: CI applies the new migrations to a database at the previous release's schema and runs the previous release's test suite against it; then the **new version creates and edits orders** (and, from phase 2a, creates `bar` users and written-off orders), and the **previous version runs against that resulting data** and must show the same lines and totals and accept a following edit, a payment attempt and a role check. A migration, or a release, that breaks the previous app fails the build.

---

## 15. Edge cases and flaws register

Each row is a case we must handle or consciously accept. "Staff accept" and "location mode" refer to the table start modes in section 7.1.

### Sessions, requests and joining

| ID | Case | Handling |
|---|---|---|
| E1 | A customer clears cookies or switches browser mid-meal | Rejoins through an Allow tap and gives a name again; in location mode checks in again. A captain who lost their browser must be re-admitted by the owner or by the old browser's Allow (T18). A draft that is still alive keeps the list |
| E2 | The captain's phone dies and the group continues | Staff accept with "anyone can send" (default): nothing changes for sending; the owner can allow joins and assign a new captain. Only-the-captain setting: a guest asks for the role, the owner is asked after 60 seconds; there is **no automatic takeover** |
| E3 | Two parties share one long table or bar | One session and one tab per table; use separate table numbers for separate parties |
| E4 | A member leaves the restaurant but the table stays open | They were admitted by a person, so they can still send until the session ends (T1); the captain can remove them; the optional "away" hold and location-mode checks limit it |
| E5 | The owner forgets to close a table | Idle lock stops ordering after 2 hours; the tab stays open; long-open tables are highlighted |
| E6 | Customers leave without paying | The owner closes with reason "walked out" and writes the tab off (E51); it is reported as a loss, not as revenue |
| E7 | A customer pays, then wants dessert | Payment closes the session; the next Add starts a new draft, its first Send is a new request (one tap) and the Accept card says "Table 5 paid 10 minutes ago" (E74) |
| E8 | The owner (or a waiter) moves the table (`switchOrderTable`) | Session and members follow the tab; the header shows the new number |
| E9 | The QR is replaced or the table is archived during a session | Session closes (`table_replaced`); the tab stays |
| E10 | Location is unavailable (location mode: GPS off, deep indoors, no signal) | Goes to the owner as a request (default) or is refused (setting); the screen explains in one line how to turn location on. Staff-accept mode never needs location |
| E11 | Clocks and time zones | All expiry and window logic uses server time; the Bhutan time zone is used only for display and reports |
| E12 | Ordering paused or feature off | Banner; the menu still works; the owner can still order |
| E13 | The legacy `/menu/<business>/<table>` link | Shows the menu only; ordering never works there |
| E14 | Same phone, two tabs of the same browser | Tabs at the same table share its cookie and device; request ids prevent duplicates. Tabs at different tables use independent cookies and orders. |
| E15 | Server restarts | No in-memory state; sessions, requests, expiry and batches come from the database; the outbox retries pending notifications |
| E51 | An earlier party left an unpaid tab and a new party sits down | Before a **new** phone can open a session over the old tab, the owner pays it, writes it off, or deliberately continues it; the Accept card shows "Table 5 still has an unpaid tab of Nu. 480". Former members who return after an idle lock send a `resume` request, and the same card shows the unpaid tab so one tap settles both (section 7.4) |
| E52 | Payment is recorded while a request is still pending | The pending request is cancelled with the session and the customer is told |
| E53 | A customer scanned the neighbouring table's sticker | The Accept card and the confirm screen name the table in large type; "move table" exists (E8) |
| E54 | A prankster checks in first at an empty table | Staff accept: the owner sees nobody there and declines. Location mode: the 10-minute and 30-minute timeouts, a guest's request, and the owner's reset (T17) |
| E55 | The same phone opens the link in another browser or an in-app browser (camera scanner, WhatsApp) | Treated as a new person; harmless duplicates; must be admitted to send; independent memberships at multiple tables are allowed (T18) |
| E56 | Members add items but nobody sends | Others see who is adding. A draft is invisible to staff, so the owner sees nothing until the captain sends; the draft ends after 30 minutes without activity or 60 in total and its list and names are deleted (7.4) |
| E57 | Two guests ask to be captain at the same moment | The server keeps exactly one captain; the first approved request wins; the other sees the new role at once |
| E58 | The captain removes a member by mistake | That browser is blocked for the session; the owner resets the table to let everyone in again |
| E59 | The restaurant location was set wrongly or the restaurant moves (location features) | The owner confirms the pin again on the map; takes effect at the next check |
| E60 | Multi-storey building or shared courtyard | Location cannot tell floors apart; accepted; staff accept covers it |
| E61 | Guests on a terrace at the edge of the radius (location mode) | The "Large" area preset; the check allows for the phone's reported accuracy |
| E62 | The owner is away from the counter while a request waits | The request expires after 5 minutes; the customer sees "Please ask at the counter"; the owner's alarm repeats; a late tap is rejected (E65); restaurants can choose "Do not allow" for location requests so nothing waits |
| E63 | The owner's phone is asleep or offline | The alarm repeats when the app is opened; push covers a locked phone once it exists; a second owner device can be registered |
| E65 | Accept is tapped after the request expired | Rejected with a short message; the customer is asked to send again (T21) |
| E66 | The customer edits the order while the request is pending | The approval is bound to the exact content, so the edit needs a new request |
| E67 | Two owner devices answer the same request | The first answer wins; the other sees "Already answered" |
| E68 | The invite link is forwarded, or the invite QR is photographed | Removed in revision 9: there is no invite link or QR (D33) |
| E69 | A friend scans the table QR | Their dishes stay in My list until they tap Add, give a name and Ask to join; the captain's Allow merges them into Our order. If the captain is silent for 60 seconds the owner can allow |
| E70 | A customer refuses location while the optional hint is on | The card shows "Not shared"; ordering continues |
| E71 | One person or script floods requests, with or without cookies | Per-table caps (1 open per device, 3 open per table, 5 per 10 minutes); requests from one table are grouped on one card with a separate row and Accept each; the alarm repeats at most 3 times per card; a restaurant-wide flood raises one notice offering "Pause customer ordering" and never blocks other tables. **Residual:** a script that knows a table's token can keep that one table from getting a request through (T5) |
| E72 | A genuine customer was declined by mistake | A 10-second Undo on Decline catches a misclick; later the owner clears the block with Reset and the customer asks at the counter. The waiting screen shows the table number large so staff can recognise the table |
| E83 | A friend who joined has items in My list | When allowed the list merges into Our order as unsent lines with the friend's name; nothing is sent automatically (section 7.3) |
| E73 | The idle lock happened and a different party sits at the table with the old unpaid tab | New phones need the owner's choice (E51); members of the old session can only send a `resume` request, accepted for up to 6 hours after the last activity |
| E81 | A former member asks to resume after an idle lock from far away | The request reaches the owner, who sees the table, the tab and the dishes waiting, looks at the table and can decline; nothing reaches a station and nothing is added to the tab until the owner accepts (T1, S3, S27) |
| E82 | An open staff-accept session ends up with no live lines (10-second Undo, customer cancel, kitchen cancel) | It is "empty": it closes after 10 minutes without activity or 30 in total (a draft is not governed by this rule, 7.4), and its tab is closed at Nu. 0 so it never blocks the next party (section 7.4, S35) |
| E74 | The same party orders again soon after paying | A new request; the card shows how long ago the table paid so the owner can accept at a glance |
| E75 | The start mode or the abuse fallback changes while sessions are open | Open sessions keep the mode they started with; only new tables use the new mode |
| E76 | The owner removes or replaces a captain who holds the invite link | Removed in revision 9: there is no invite link |
| E77 | A customer has no smartphone or no data | Staff ordering stays as today |
| E78 | Two members send the same shared list at the same moment | Each send names the reviewed rows and versions and consumes them once, atomically (8.2, 14.3). The first send wins; the second gets "Already sent" with the earlier result, and nothing is billed twice. Edits made after the review stay in Our order. Two members who each add a portion of the same dish still get both portions |
| E84 | A remote browser starts the draft or sends the first order for a table where a real group sits | **Accepted risk** (T23, D31): the owner looks at the table and at the dishes on the card; the real group's join request goes to the captain and, after 60 seconds, to the owner, who can give the table to the real group's phone in one tap or reset the table; the 2-minute undo, the large-order hold and the per-table limits apply (7.5, S38) |
| E88 | A member undoes a send within 10 seconds, or cancels one sent line | Undo returns the submission's rows to Our order with a version bump, so nothing has to be re-added; a single-line cancel does not return its row (8.2, 14.3, S43) |
| E89 | The new release is rolled back after it created `bar` users or written-off orders | Not allowed until phase 2a is live and is the rollback target; otherwise restore from the pre-deploy dump (14.9, D30, S42) |
| E90 | The owner taps a phrase that is not the phone's | Removed in revision 9: there are no match phrases (D31) |
| E85 | A member who added a line is not the one who sent it | Cancel rights follow `added_by_device_id`, not the submitter or the nickname (8.2, S40) |
| E86 | A resume is accepted while other former members are still at the table or have left | Only the requesting phone is reauthorized; the others join again like anyone else (7.4, S41) |
| E87 | An outbox worker is slow, or crashes, while its lease runs out | A small batch and a 10-second send timeout; completion is conditioned on the claim generation; delivery is at least once and duplicates are hidden (14.8, S36) |
| E91 | Two phones tap Add at an empty table at the same moment | One live session per table (unique index): the first becomes the captain; the second sees "Table 5 already has an order" and asks to join (7.2, S46) |
| E92 | A remote person or a script starts a draft on an empty table | Nothing reaches staff or a station; the draft ends after 30 minutes without activity or 60 in total; a real group's join request reaches the owner after 60 seconds, who can **give the table to the real group's phone in one tap** or reset the table; at most 5 drafts per table in 10 minutes. A script that restarts with a new cookie costs the real group up to 60 seconds and one owner tap each time (T17, S46, S52) |
| E93 | The captain's phone dies while the group is still deciding | The owner assigns a new captain (nobody else can send the first order); the list is kept while the draft lives (7.3) |
| E94 | The first order waits for staff and a friend adds a dish, or asks to join and is allowed | The list is locked and nothing is added to it; an allowed friend's dishes merge only after the owner has accepted (or the request expired and the draft is open again); after a Decline nothing merges, the session is closed and the dishes stay in the joiner's own My list, so the content being decided never changes (7.2, 7.3, T21, S47, S50) |
| E95 | Staff look for the name of the person who ordered | There is none on any staff screen: the card shows the table, the dishes and the total; where a member must be picked they are "Guest 1", "Guest 2" (8.3, T24, S44) |
| E96 | A table closes while names are on screen | Every nickname is set to null in the same transaction as the close; the phones go to browse-only; the next table asks for a name again (7.4, 14.3, S45) |
| E97 | A draft is declined or ends | Its names are deleted on the server; a Decline blocks the captain's browser for the day, with a 10-second Undo for the owner; **the dishes stay in the captain's own My list on that phone**, so a misclick does not cost the group its list (7.2, S45) |
| E98 | A kitchen ticket arrives during the undo time | It shows "just sent" and Start becomes available after the undo time; an undone line disappears from the queue (9.2, S48) |
| E99 | A person who is not at the table scans its QR and taps Add | They are told only "Table 5 already has an order"; no name is shown and none is returned by the endpoint until they are admitted (7.2, T24, S49) |
| E100 | Two phones ask to join and the owner must tell them apart | Each shows "You are Guest 3" and "You are Guest 4" on its own screen; the owner's card shows the same numbers and the owner asks at the table who is which (7.3, 9.1) |
| E101 | A session has expired but the scheduler has not run yet, and someone scans that table | Customer endpoints already treat it as closed and return no names; the Add endpoint closes it (clearing names in the same transaction) and starts the new draft; the late tick finds nothing to do (7.4, 14.3, S45, S51) |
| E102 | The captain is a squatter and the real group's join reaches the owner | One tap, "Give the table to this phone", makes the real group's phone the captain and blocks the squatter's browser (7.5, T17, S52) |
| E103 | A remote captain was accepted and keeps sending | No limit of one order exists: the owner stops it with "Nobody at this table?" (2 minutes), Reset or Give the table to another phone; until then only the per-table caps, the large-order hold and the kitchen's deliberate Start bound it (T23, S52) |

### Orders

| ID | Case | Handling |
|---|---|---|
| E16 | An item sells out while it is in the list | 409 with the list of sold-out lines; the list marks them; the rest can be sent |
| E17 | The price changes while it is in the list | The confirm screen shows current prices; the server always uses current prices |
| E18 | An item or size is deleted from the menu | 409 with a clear message |
| E19 | Two phones act at the same time | One short transaction per action with a row lock (14.2); the unique open-order index keeps a single tab; list edits and sends are serialised per session |
| E20 | Double tap or retry on Send | A required `client_request_id`, unique within its scope (customer device, or staff user and restaurant); a repeat returns the first result; the same key with different content is refused |
| E21 | Huge orders | Caps (7.10); more than 15 lines, **or** a total quantity above 60, **or** a value above Nu. 5,000 waits for the owner's OK; bigger than 30 lines goes through the owner |
| E22 | A customer cancels a line as the kitchen starts it | Whoever commits first wins; the loser gets a clear message |
| E23 | The kitchen cannot make an item | The kitchen cancels the line with a reason and can mark it sold out; the table is told; the bill adjusts |
| E24 | The owner edits the order while customers add to it | Both use the same order service with row locking (14.2); no lost updates |
| E25 | Tax and service charge | Read from `business_information` on the server; the client value is ignored. This also removes F10 for staff ordering |
| E26 | Rounding | One rule shared by the customer total, the bill and the receipt (reuse the existing receipt helper) |
| E27 | Cancelled lines | Excluded from totals, receipts and "items sold" analytics, kept in the audit trail |
| E28 | Notes or names with markup or very long text | Limit, strip control characters, render as text only |
| E29 | Allergy notes | Shown prominently on the ticket; the customer screen says notes are requests, not guarantees |

### Stations

| ID | Case | Handling |
|---|---|---|
| E30 | Bar is on but nobody is logged in at the bar | Lines show in the owner view with a warning after 5 minutes (raised by the scheduler) |
| E31 | A category moves from kitchen to bar mid-service | Only new lines move (the station is copied onto the line) |
| E32 | Separate bar is switched on or off mid-service | Same; plus the "Re-route open lines" action |
| E33 | Items that fit neither (Irish coffee, ice cream) | Item-level station override |
| E34 | Set menus with a food and a drink | Out of scope; the owner enters the parts as separate lines |
| E35 | Food ready before drinks, or the reverse | Per-line status; the table sees which part is ready |
| E36 | Kitchen printers | Out of scope; the ticket layout is print-friendly so it can be added |

### Batches

| ID | Case | Handling |
|---|---|---|
| E37 | A line arrives after the batch closed | Opens the next batch |
| E38 | A line is cancelled after the batch notification | Counts update and a small notice is shown |
| E39 | Kitchen screen closed when a batch ends | The notification waits in the outbox and is retried; the alarm repeats when the app is opened; push covers a closed app once it exists; the owner's "All" view also shows it |
| E40 | Partly ready batch (5 of 7) | Per-line actions; no automatic allocation |
| E41 | Very quiet period | The batch holds one order; the ticket already showed it immediately |
| E42 | Two server instances | The database statement that closes a batch returns the row to only one of them; the outbox row is unique |
| E43 | Differing notes on the same dish | Counted as separate rows in the prep list |

### Accounts and operations

| ID | Case | Handling |
|---|---|---|
| E44 | Existing waiter accounts | Kept and unchanged (D17), including in the cutover import; waiters use the same shared order service, so they also respect sold out and server-side rates |
| E45 | A restaurant with only an owner and a kitchen | The owner handles requests and serving; no extra role is needed |
| E46 | A shared kitchen tablet stays logged in | Staff sessions last 7 days; the screen reconnects after a drop and shows a banner |
| E47 | Analytics | Add bar versus kitchen split and customer versus staff source; written-off tabs and cancelled lines shown separately; peak hours unchanged |
| E48 | Data retention | Sessions, devices and lists pruned after 30 days, audit events after 1 year, by the existing cleanup endpoint |
| E49 | Open unpaid orders at the cutover | A write freeze does not settle them. The runbook drains them (pay or write off) before the export and a preflight check must show zero, otherwise the cutover stops (D23) |
| E50 | Existing weakness: client-supplied rates, no lock on line updates | Fixed as part of phases 1 and 3, not left for later |
| E64 | Practice orders reaching reports or bills | Practice sessions and submissions carry `is_test`; every report, receipt and bill query excludes them; a test checks it |
| E79 | A crash between committing a state change and sending its notification | The outbox row was written in the same transaction, so the worker sends it after restart; duplicates are hidden by event id (S29) |
| E80 | The scheduler stops running | A banner on the owner's screen after 3 minutes without a tick; ordering itself keeps working because decisions are made in SQL on each request |

---

## 16. Delivery plan

Each phase is one or more small PRs into `development`, each reviewable on its own. The feature stays **off by default** (`customer_ordering_enabled = false`) until the last phases and a pilot.

**An indoor-location pilot comes before any location feature is built.** Run a small test page at the restaurant on about 10 phones: iPhone Safari, Android Chrome, and the in-app browsers diners actually use (camera scanner, WhatsApp). Measure permission outcomes, reported accuracy and time to a position, without keeping raw coordinates. The results choose the radius, the timeout and the fallback policy. The earlier "a second or two" for a position is an assumption that this pilot must confirm. It gates phase 5b only; the default staff-accept mode does not depend on it.

| Phase | Content | Depends on | Rough size |
|---|---|---|---|
| **0** | This plan reviewed; open decisions answered | none | review time |
| **1. Sold out and server rates** | "Sold out" label and wording; server check at submission (owner path too); live availability endpoint; read tax rates on the server. **Fixes F8 and F10 for everyone.** | none | 1 to 2 days |
| **2a. Guards on every mutation** (compatibility release) | an allowlist of roles on **every** server mutation and API route (an unknown role gets nothing); the payment actions accept only a `pending` order (`completed`, `written_off` and any other state refused); `completePayment`'s route is removed or guarded. **Fixes F18 for everyone and is the rollback target the `bar` role and `written_off` need** | none | 1 to 2 days |
| **2. Roles** | add the `bar` role (schema only until 2a is live); keep `waiter` unchanged (D17, D25); role matrix in section 5; proxy and screens | 2a for creating `bar` users | 1 day |
| **3. Order lines and service** | `order_items` and `order_submissions`; shared order service; row locking; short transactions; idempotency scopes; per-line notes; importer change and total comparison. **Fixes F11 for everyone and must land before the production cutover**, when the one-step change is still safe (section 14.9). | 0 | 4 to 5 days |
| **4. Stations** | `business_settings`; category and item station; line tagging; station screens; owner "All" view and "To serve" list; kitchen and bar sold-out toggle | 2, 3 | 3 days |
| **5a. Drafts, sessions and staff accept** | requests table and the Accept card (dishes and total, no names); **drafts**, sessions, members and join by Allow (no invite link); shared list with names that are deleted when the table closes and never shown to staff; captain rules (the captain sends the first order); "Nobody at this table?" undo; unpaid-tab write-off (writing `written_off` only once 2a is live and is the rollback target); kill switches; expiry and cleanup | 2, 2a, 3 | 5 to 6 days |
| **5b. Location mode and hint** (opt-in) | restaurant location with map; location check at request and send; unknown-location requests; takeover approval; abuse fallback | 5a and the indoor pilot | 3 days |
| **6. Customer ordering** | public endpoints; My list and Our order UI in plain words; customer live stream; 10-second undo; behind the flag | 3, 4, 5a | 5 days |
| **7. Consolidation, scheduler and outbox** | batches; prep list view; bulk actions; `tick` endpoint and VPS timer; notification outbox | 4 | 4 days |
| **8a. Staff app basics** | sound and the repeating alarm; screen kept awake; installable app; practice table; setup wizard; printable guide | 5a | 3 days |
| **8b. Push notifications** | service worker; subscriptions; sending through the outbox | 7, 8a | 3 days |
| **9. Polish** | analytics split; accessibility; docs | 6, 7, 8a | 2 days |

Rough total: the phases above add up to **35 to 39 working days, about 7 to 8 weeks** for one developer, **including** location mode (5b, 3 days) and push (8b, 3 days). The **core without 5b and 8b is 29 to 33 days, about 6 to 7 weeks**, which is what a first release needs (staff accept, sound and the repeating alarm). A reviewer called the earlier 4 to 5 weeks tight, and this is still an estimate to be corrected by whoever builds it. Revision 9 changes what phase 5a contains (a draft state and name clearing in, the invite link and the match phrase out) but not its estimate. Revision 10 adds the guest numbers and the expiry-close step to 5a (about half a day), inside the stated range. Dropping the captain's automatic takeover, the Wi-Fi match and the per-IP limit removed work, and adding the scheduler, the outbox and the request mechanism added some back.

Order of work: phases 1, 2a and 3 first and in parallel (they touch different files, and 1, 2a and 3 fix bugs that exist today for every restaurant), then phase 2 once 2a is live (2a is also the first thing worth hotfixing on `main`, which has the same payment actions); then 4 and 5a in parallel; then 6, 7 and 8a in parallel; then 5b after the pilot, then 8b and 9. Sound and the repeating alarm ship **before** push because push is best effort and iPhones need a Home Screen install.

### Acceptance criteria (summary)

- **1:** a sold-out item cannot be ordered by any path; the customer sees "Sold out" within 30 seconds of the toggle; staff ordering respects it.
- **2a:** no server mutation or API route runs for a role that is not on its allowlist (a kitchen, waiter, unknown or future `bar` login cannot complete or record a payment); a payment can be recorded or completed only on a `pending` order; the previous release's tests and the new release's data pass the S42 data-level check.
- **2:** the `bar` role exists and the waiter role behaves exactly as before, including moving a table; each role can do exactly what the matrix in section 5 says and nothing else (tested).
- **3:** two simultaneous updates to one order never lose a change (tested with parallel requests); receipts and payments give the same totals as before for **every** existing order; no push or network call happens inside a row lock; every migration in the phase is classified expand or contract and the compatibility check (S42) passes.
- **4:** with the bar off, every line goes to the kitchen; with it on, drinks go to the bar; each screen shows only its lines.
- **5a:** with staff accept, nothing reaches a station until the owner taps Accept (or the table is already open); a draft is invisible to staff and the stations and ends after 30 minutes without activity or 60 in total; only the captain can send the first order; an expired or changed request cannot be accepted; a joiner needs the captain's Allow (or the owner's after 60 seconds); payment and QR replacement close the session; accepting one request never authorizes another browser; **no staff, kitchen, bar or waiter response contains a name, and every name is null after a close, for every close reason**; a send consumes the shared list once and cancel rights follow who added the line; idle expiry never completes a bill and an idle table can be resumed only with the owner's tap, for the requesting phone only; an open session with no live lines closes, while a draft follows only the draft rules, and an expired session returns no names before the tick runs; a request flood against one table does not affect other tables.
- **5b:** the documented limits of location are stated in the product's help text; a far position is refused; unknown positions follow the policy with expiry; takeover never happens without approval; the abuse fallback engages.
- **6:** every security test in section 19 passes; a full order from scan to served works on a phone in two taps from the menu (after the table is open).
- **7:** counts in the prep list match the tickets exactly; a batch notifies once, also with two server instances and after a crash; a missed tick is caught up on the next one.
- **8a:** an unacknowledged new order alarms again within 60 seconds; the owner can complete the practice order using only the printed guide.
- **8b:** a locked phone with a subscription receives a test push; duplicates are hidden on the screen.

### Rollout

1. Merge phases behind the flag; seed data covers a bar user and a practice table.
2. **Pilot** with one restaurant for one week; the owner runs the practice table first; a 10-minute walkthrough for owner, kitchen and bar. Staff accept is the pilot mode.
3. Review the audit table, rate-limit events, how long Accept taps take and how many requests were declined or undone; tune the limits.
4. Offer it to other restaurants one by one. Old Factory and The Basement keep today's behaviour until their owners choose.
5. **Cutover coordination:** the Postgres cutover (Hemanthlepcha) happens with or before these migrations. Unpaid tabs are **drained before export** and the preflight check must show zero or the cutover stops (D23). The importer defaults every new column, converts lines (14.2), compares every historic order's total, and imports waiter accounts unchanged.

---

## 17. Decisions

"Answered" items come from the owner's walkthrough and replies on 2026-11-14 (Appendix C). "Agreed" means the reviewers on this PR agreed. KezangLoday has agreed with D20 to D26 (re-review of revisions 3 and 4). The rest have a recommendation, so a plain "agreed" is a valid answer.

| ID | Question | Status and answer | Who decides |
|---|---|---|---|
| D1 | How does a table start ordering? | **Superseded by D19.** Revision 2's automatic check-in by location is now one of the modes | Owner |
| **D2** | Who approves and closes tables? | **Answered.** The owner only; no cashier role (section 5) | Owner |
| **D3** | Who marks items served? | **Answered.** Kitchen and bar mark Ready, the owner marks Served (one button for all Ready items of a table); a waiter keeps today's "served after ready"; customers never mark anything | Owner |
| D4 | Join code for extra devices | **Dropped.** Replaced by the captain's Allow tap (section 7.3); the invite link of revisions 3 to 8 was removed too (D33) | none |
| **D5** | Consolidation: notify only, or hold orders | **Answered.** Never delay; combined view and notification only | Owner |
| **D6** | Batch window | **Answered.** Rolling window, 5 minutes (settable to off, 10, 15) | Owner |
| D7 | Normalize order lines into a table before the cutover | **Agreed** by Hemanthlepcha, dnamgyal00 and KezangLoday (14.2). Phases 1 and 3 ship first | Hemanthlepcha |
| **D8** | Idle limit | **Answered.** 2 hours with an open, unpaid tab and no new orders locks ordering. It never closes the tab or completes the bill, and the limit is a setting. Resuming after the lock needs one owner tap (7.4) | Owner |
| **D9** | Customer cancel window | **Answered.** Until the kitchen starts the line | Owner |
| D10 | Sold-out behaviour | Answered: sold out until the owner resets it, no automatic reset. Addition: kitchen and bar may mark an item sold out, only the owner resets it. **Agreed** by KezangLoday; owner to confirm | Owner |
| D11 | Block ordering outside opening hours | **Dropped** | none |
| **D12** | Show the customer a total | **Answered.** Yes | Owner |
| D13 | Per-line notes (and keep the order-level note) | **Agreed** by all three reviewers (200 characters, rendered as text) | Hemanthlepcha |
| **D14** | Staff notifications | **Answered.** Sound and push, and an interface that adds no burden. Revised order: sound and the repeating alarm first, push after (D26) | Owner |
| D15 | Who can send for a table | **Revised by D19 and D31.** The **first order is always sent by the captain**; for later rounds a setting: anyone in the table (default with staff accept) or only the captain (suggested for location mode) | Owner |
| D16 | When a phone's location cannot be confirmed (location mode) | **Agreed** by all reviewers, with a waiting message and a 5-minute expiry (now in 7.5 and 8.1). Applies only to location mode | Owner |
| **D17** | Existing waiter accounts | **Answered.** Keep the waiter role; it stays optional and unchanged (section 5) | Owner |
| D18 | Restaurant Wi-Fi | **Dropped from the first release** (shared guest Wi-Fi, carrier addresses and forwarded-header risks). If added later: explicit network confirmation, only resolves "cannot tell", never overrides "away" | none |
| **D19** | How does a new table start ordering? | **Answered (2026-11-14).** A per-restaurant setting: **staff accept the first order (default)**, automatic by location (opt-in), pay first (reserved). Proposed by KezangLoday and adopted by the owner | Owner |
| D20 | Pay first | Proposed: do not build until a payment confirmation source exists (a bank or NQR notification). Run a short spike to find out if one exists; until then the value is reserved in the setting but blocked by a database check | Owner, Hemanthlepcha |
| D21 | Client IP and per-IP limits | **Confirmed by Hemanthlepcha, with two additions to S24** (the real client address over IPv4 and IPv6 through Docker's published ports; no other container on the shared network). Behind the merged Caddy setup (no published app port, Caddy sets `X-Forwarded-For`) read the first `X-Forwarded-For` entry, confirm it with S24 on the real stack, keep a startup check, never use IP to prove presence, drop the per-IP check-in limit for a high backstop (14.8, 7.10) | Hemanthlepcha |
| D22 | Scheduler and outbox | Proposed: a VPS timer calling a secret-protected `tick` endpoint every minute with an advisory lock, and a notification outbox written in the same transaction as the state change (14.8) | Hemanthlepcha |
| D23 | Cutover and unpaid tabs | Proposed: drain unpaid tabs before export and stop the cutover if a preflight check is not zero (14.8, 16) | Hemanthlepcha, Owner |
| D24 | Large-order rule and abuse fallback | Proposed: held above 15 lines, or total quantity 60, or Nu. 5,000; abuse fallback after 3 undos in 30 minutes; request caps **per table** (5 per 10 minutes) with one merged card, at most 3 alarm repeats and one restaurant-wide notice above 30 requests in 10 minutes (7.5, 7.10) | Owner |
| D25 | Waiters and moving a table | Proposed: keep the waiter's ability to move a table, as today (section 5) | Owner |
| D26 | Order of notification work | Proposed: sound, alarm and installable app first (phase 8a), push later (phase 8b) | Owner |
| D27 | Matching a request to a person | **Superseded by D31 (revision 9).** The match phrase was removed by the owner's decision of 2026-11-16; the remaining risk is T23 | Owner |
| D28 | Importer ID mapping | Proposed: fresh UUID for every imported line, old id kept in `legacy_line_id`, importer tests with missing ids (14.2, 14.8) | Hemanthlepcha |
| D29 | Migration policy | Proposed, **revised after Hemanthlepcha and dnamgyal00 held it**: every migration is backward compatible with the previous app version (expand); destructive changes ship later in their own migration (contract); after go-live both representations are written until the rollback target also reads the new one; CI runs the previous release's tests against the new schema **and against data the new release created and edited** (14.9, S42) | Hemanthlepcha |
| D30 | New roles and states: schema first, activation later | Proposed: ship phase 2a first (role allowlist on every mutation; payment actions accept only a `pending` order) and create `bar` users or write `written_off` only once it is live and is the rollback target; otherwise document that rollback past the activating release is not allowed (14.9, F18) | Hemanthlepcha, Owner |
| **D31** | A shared draft first, one staff check at the first Send, no match phrase | **Answered (2026-11-16).** The first phone to add a dish at an empty table starts a draft and is the captain; friends join with the captain's Allow; the captain sends the first order once and that is the only staff check; the owner sees the table, the dishes and the total and taps Accept or Decline. Later rounds need no approval. **This replaces D27 and reopens** dnamgyal00's P1 on revision 5 and Hemanthlepcha's cost point on revision 6, so **the reviewers are asked to confirm** (T17, T23, Appendix D) | Owner (answered); reviewers confirm |
| **D32** | Names | **Answered (2026-11-16).** Required, asked once when a phone starts or joins the list; never shown to the owner, kitchen, bar or waiter; stored only on the member record; deleted when the table closes; not remembered on the phone (8.3, 14.3, T24, S44, S45) | Owner |
| **D33** | Invite link or QR | **Answered (2026-11-16): removed.** Friends join by scanning the table QR and the captain's Allow (7.3). This removes T22, S37 and the invite handling | Owner |
| **D34** | Undo time | **Answered (2026-11-16).** 10 seconds (a setting, 5 to 15) for the customer's undo after Send, the owner's Decline undo and staff actions; a station's Start waits for it (8.2, 9.2) | Owner |
| **D35** | Refinements from the reviews of revision 9 | Proposed (revision 10): no name before admission; "You are Guest N" labels; a join merges only after the owner has accepted the first order (or it expired); expiry enforced on read and by the Add endpoint, not only by the tick; the empty timeout applies to open sessions only; "Give the table to this phone" in one tap; the dishes stay in the captain's own My list after a Decline; T23 says plainly that an accepted remote captain can keep ordering. **Reviewers confirm** | Hemanthlepcha, dnamgyal00 |

---

## 18. Alternatives considered

| Alternative | Why not (or why only as a setting) |
|---|---|
| **Location as the only proof (revision 2's default)** | Location is a claim made by the browser. Anyone can send the restaurant's coordinates to the endpoint, and it does nothing against someone who is inside the restaurant. Kept as an opt-in mode with honest limits (section 7.2). |
| **Staff approve every order, not just the first** | Too much work at the busiest moment. One tap per table visit is the compromise. |
| **A join code for extra phones** | Friction for every group and a typing step. Replaced by an Allow tap (the invite link of earlier revisions was dropped too, D33). |
| **A match phrase on every request** | Removed in revision 9: it made the first order slower at the busiest moment. The owner looks at the table instead; the remaining risk is T23 (D31). |
| **Staff check before the group builds a list** | The group would wait for staff before it could even add a dish. The check moved to the captain's first Send, after the group has decided (D31). |
| **Everyone orders for themselves with no shared list** | A stranger's order would go straight to the kitchen, and the group cannot see the whole order. |
| **Only the captain can send** | Simpler to reason about but makes the group wait for one person. Kept as a setting (suggested in location mode). |
| **Automatic takeover of the captain role after 30 seconds** | A nearby stranger could wait for a locked phone and take over. Replaced by an Allow tap or the owner's approval. |
| **Restaurant Wi-Fi as a check** | Many restaurants have none, guests do not join, and public and carrier addresses are shared or forwardable. Left out of the first release. |
| **Recognising the phone itself** | Not possible in a browser: a cookie identifies a browser, and a second browser or a private window looks like a new person. The design tolerates this instead (section 7.7). |
| **Pay first as the only mode** | Needs a way to confirm a payment arrived. We cannot confirm one today, so it is reserved (D20). |
| **SMS or phone OTP** | Cost, delay, and it collects personal data we do not want. |
| **A rotating QR on a table tablet, or NFC tags with a one-time link per tap** | Hardware cost and upkeep. A good future upgrade for high-risk venues: a one-time link would make a forwarded link useless. |
| **A printed static PIN on the table** | Same weakness as the QR: anyone who sat there once knows it. |
| **Keep order lines as JSON with locking** | Works as a fallback (14.2) but leaves slow, awkward station and batch queries and whole-order rewrites. |
| **Separate orders per station** | Breaks the one-tab-per-table rule and complicates payment and receipts. Lines tagged by station give the same routing without that. |
| **Hold orders until the window ends** | Delays food for customers; the kitchen gets the combined view without holding. |
| **Rely on timestamps with no scheduler** | Nothing executes when no request arrives. Replaced by a named scheduler and an outbox (14.8). |

---

## 19. Testing strategy

**Unit and integration tests** (the repo has Vitest; database-touching tests use the Docker dev database, not mocks, because the important rules live in SQL: unique indexes, row locks, expiry queries, request answers):

- station tagging: every combination of `separate_bar`, category station, item override;
- session lifecycle and expiry: every transition in 7.4, idle expiry, the empty timeout and its hard cap, the "closing never completes the bill" rule, resume requests and the closure table, emptied sessions;
- requests: expiry, content binding, first-answer-wins, cancellation when a session closes;
- captain: starting a draft, join with Allow and the owner's fallback after 60 seconds, removal rules, takeover needing approval, two simultaneous first Adds;
- drafts: expiry (30 minutes without activity, 60 in total), one live session per table, the per-table draft cap, the first order sent only by the captain, the list locked while staff answer;
- names: required, never returned by any staff, kitchen, bar, waiter, receipt, analytics or audit response, set to null in the same transaction as every kind of close, never copied onto an order line, not in logs;
- location (location mode): distance and accuracy cases at the edge of the radius, missing position, very poor accuracy, the optional grace period;
- limits: each cap in 7.10 returns the right error, including quantity and value for large orders;
- consolidation counts: prep list equals ticket totals, notes keep rows apart, cancelled lines excluded, batch closes once under concurrent callers;
- outbox: a crash between commit and send, retries, duplicate hiding;
- totals: the customer total, bill and receipt agree.

**Security tests** (each must pass before the feature leaves the flag):

| ID | Attempt | Expected |
|---|---|---|
| S1 | Order with no cookie | 401 |
| S2 | Order with a cookie from a closed session | 401 |
| S3 | Order with an idle-expired session | 401 and the session is marked closed; a former member can only send a `resume` request, and nothing reaches a station until the owner accepts (S27) |
| S4 | Table 5's cookie, body names table 6 or another business | The body is ignored; the order lands on table 5 only |
| S5 | Prices, tax rate or station sent in the body | Ignored; server values used |
| S6 | Sold-out item in a submission | 409, nothing saved |
| S7 | Same `client_request_id` twice | Same content: one order. Different content with the same key: 409. Missing key: 400 |
| S8 | A member calls Place order when only the captain may send | 403 |
| S9 | A removed or blocked device keeps using its cookie | 401 |
| S10 | The legacy `/menu/<business>/<table>` link tries to order | No endpoint works without a session |
| S11 | Note or name with markup | Stored and shown as text |
| S12 | Customer stream asks for another table | Only its own table's events |
| S13 | Spam beyond caps | 429 and no new rows |
| S14 | Kitchen, bar or waiter calls an action outside the matrix (a waiter answering a request, closing a table, or taking payment), through the server action **and** through the API route (including `/api/order/complete-payment`) | 403. **Fails on today's code (F18); fixed by phase 2a** |
| S15 | Staff accept: Send from a phone with no session and no Accept | Lines are held; nothing reaches a station; nothing in the bill |
| S16 | Accept after the request expired, with changed content, or after the session closed | Rejected; nothing reaches a station |
| S17 | Two owner devices answer one request | The first wins; the second is told |
| S18 | A stranger with the table QR tries to join; a join request after the session ended or after a reset | Joining needs Allow; a request for a closed session is refused |
| S19 | Only-the-captain setting: a guest waits for the captain to be silent | The role never passes without an Allow or the owner's approval |
| S20 | Large order by lines, by total quantity (15 lines of 20) and by value | Held; invisible to the kitchen until the owner says OK |
| S21 | The owner taps "Nobody at this table" | Order cancelled, session closed, that browser blocked for the day |
| S22 | Inspect the database, request logs and error reports after position checks | No coordinates anywhere, only the result and distance bucket |
| S23 | A practice order | Absent from reports, receipts and bills |
| S24 | Forged `X-Forwarded-For` and `X-Real-IP` sent through **the real compose stack** (Caddy in front, app port unpublished); a direct request to the app container; the trusted header missing in production; **a request from a real client over IPv4 and over IPv6 through Docker's published ports**; a check that no other container is on the shared `tohzawasho` network | The IP the app uses is the **real client address** for both IPv4 and IPv6 (not the Docker gateway), never the forged one; the app is not reachable around Caddy; IP-keyed limits are off when the header is untrusted or every client looks like the gateway. This test is what confirms Caddy's documented default |
| S25 | Location mode: a forged near position at an empty table; a far position | The forged one becomes captain (accepted, documented residual) but caps, the large-order hold and the abuse fallback engage; the far one is refused |
| S26 | Location mode: checked-in then unknown, owner-approved then unknown, expired request, session closed during approval | Fresh location or owner approval each time (or the bounded grace period); late approvals rejected |
| S27 | Resume after an idle lock; after payment, removal, an owner reset, QR replacement and "Nobody at this table" | Idle: only through a `resume` request the owner accepts, within 6 hours of the last activity; no resume at all in the other cases |
| S28 | Staff or customer reads station queues of another restaurant; a line points at another restaurant's order | Scoped by `business_id`; the composite keys refuse the row |
| S29 | A crash after committing a state change and before sending its notification; a crash after sending and before recording it | Sent after restart; a duplicate is hidden by event id |
| S30 | Two staff users, or two restaurants, use the same request key | No collision; a conflicting payload with one key is refused |
| S31 | Cutover preflight with a pending order, then with none; importer fixtures with a current `line-...` id, a missing id and several identical lines | The importer refuses with a pending order; with none it converts, gives every line a fresh UUID, keeps the old id in `legacy_line_id` (null if none), and every historic order's total **and line count** match |
| S32 | Three "Nobody at this table" undos in 30 minutes in location mode | The restaurant switches to staff accept for 1 hour and the owner is notified |
| S33 | A resume request from a former member after an idle lock, and from a different phone | Former member: owner card with the tab and the dishes waiting; nothing is added until Accept; only the requesting phone is reauthorized. Different phone: the unpaid-tab choice applies |
| S34 | A cookie-less flood of requests against one table, and against all tables the script knows | Per-table cap (5 per 10 minutes); one merged card; the alarm repeats at most 3 times; other tables are unaffected; one restaurant-wide notice, no block |
| S35 | An open staff-accept session emptied by the 10-second Undo, a customer cancel or a kitchen cancel; separately, a draft with basket activity beyond 30 minutes | The open session closes after 10 minutes without activity or 30 in total; the draft is not closed by that rule and lives by the draft rules (30 minutes without activity, 60 in total); the tab is closed at Nu. 0 and excluded from reports; the next party is not blocked |
| S36 | The outbox worker and the tick under load; a crash after claiming | No push or network call runs inside a transaction or a row lock (a test hook asserts there is no open transaction during send); an unsent row is retried after its lease. A **live slow worker** that outlives its lease and a **crashed worker** both end in at-least-once delivery: the duplicate is hidden by event id and the late completion of a stale claim is ignored (conditioned on the claim generation); the test no longer promises "never twice" |
| S37 | The invite link | Removed in revision 9 (no invite link, D33) |
| S38 | Two requests for the same table (a remote one and a genuine one); a join and a resume request | Each is its own row with its own Accept and Decline; approving one never authorizes another browser; there is no "accept all". Which one is genuine is the owner's judgment (T23) |
| S39 | Two members send the same shared list at the same moment with different request keys; two deliberately added portions of the same dish | The rows are consumed once, so nothing is billed twice and the second send gets "Already sent" with the earlier result; edits made after the review are not included; both portions of the same dish remain valid |
| S40 | A sends B's list line; C tries to cancel it; two members share a nickname; old devices are pruned | B can cancel it while it is Sent, unrelated C cannot, a shared nickname gives no shared permissions, and pruning devices never deletes billed lines |
| S41 | Resume with two former devices, one still at the table and one gone | Only the requesting phone is reauthorized; the other must join again (captain's Allow) |
| S42 | Compatibility check at the **data** level: CI applies the new migrations to a database at the previous release's schema and runs the previous release's test suite; then the **new version creates and edits orders** (and, from phase 2a, creates `bar` users and written-off orders), and the **previous version runs against that data** | The previous version shows the same lines and totals and accepts a following edit, a payment attempt and a role check; a written-off order cannot be completed and a `bar` user is denied by the previous version's guards. A migration or release that breaks this fails the build (14.9) |
| S43 | A member presses Undo within 10 seconds of a send, and another member cancels one sent line | Undo returns the submission's rows to Our order with a version bump (nothing to re-add; a stale send naming the old version is refused); the single-line cancel does not return its row |
| S44 | Staff, kitchen, bar, waiter, receipt, analytics and audit responses for a table whose members have names | None contains a name or a `nickname` field; where the owner must pick a member they are "Guest 1", "Guest 2" |
| S45 | A session closes for each reason (paid, owner closed, owner reset, idle, empty, QR replaced, declined, draft ended) | Every nickname of that session is null afterwards, set in the same transaction as the close; no name in order lines, logs or error reports; the next table asks for a name again. **Idle, empty and draft-ended are also tested through a late tick**: before the tick runs the customer endpoints already return no names for the expired session |
| S46 | Two phones tap Add at an empty table together; an old scan; a script starts drafts; a draft is left alone | One live session per table, so the second phone must ask to join; a draft never appears to staff before Send; it ends after 30 minutes without activity or 60 in total; the per-table cap holds |
| S47 | A guest tries to send the first order; the captain sends it | The guest is refused ("Ask Karma to send"); the captain's Send creates the request; the list is locked while it waits and opens again if the request expires after 5 minutes; **an add or a merge during the wait does not change the content hash of the pending request** |
| S48 | Undo at 9 and at 11 seconds; a station taps Start inside the undo time | Undo works inside 10 seconds and returns the rows; after that the line is final; Start is refused until the undo time has passed |
| S49 | A phone that has not been admitted opens the table's join screen and calls its endpoint | No name of any member appears in the page or in the response; only "this table has an order" and the phone's own "You are Guest N" after it asks |
| S50 | A friend is allowed while the first order is waiting for staff | Their dishes are not merged until the request is answered; the owner's Accept applies to exactly the content that was shown; after Accept or expiry the dishes merge; after a Decline nothing merges (the session is closed, the joiner's dishes stay in that phone's local My list and a new admission is needed) |
| S51 | A session whose draft or idle limit has passed, the tick has not run, and a phone taps Add at that table | The customer endpoints return no names; the Add endpoint closes the expired session (names cleared in the same transaction) and the new draft is created at once; the late tick makes no change |
| S52 | A squatter is captain, the real group's join reaches the owner, and the owner taps "Give the table to this phone"; also an accepted remote captain sends a second order | The real phone becomes the captain, the squatter's browser is blocked and cannot send; the second order of an accepted remote captain is accepted until the owner removes it, within the caps (the documented T23 behaviour) |

**Manual QA script** on the seeded dev data: scan, add dishes (the name is asked once), ask to join from a second phone, the captain allows, items added from both, the captain sends, Accept on the owner screen (check that no name appears on the owner, kitchen or bar screens), kitchen and bar progress, a later round sent by the second phone, sold-out toggle live, owner serves all, bill, pay, check that the names are gone, re-scan after close, idle lock by shortening the setting, an expired request, a Decline and its Undo, two owner devices answering. Location mode: a far position faked in the browser's developer tools, a refused permission. The seed gains a `bar` user and a practice table.

**Load check:** a small script with 30 tables sending orders every 20 seconds for 10 minutes against one server instance; watch response times, stream delivery delay and database connections (the pool is 10).

**Indoor location pilot:** before phase 5b (section 16).

**Usability check** in the pilot: the owner and one kitchen staff member complete the practice order with only the printed guide; a customer unfamiliar with the system orders in under a minute.

---

## 20. Risks and success measures

| Risk | Mitigation |
|---|---|
| Scope is large | Phased PRs, each useful alone; flag off by default; fixes for existing bugs ship first |
| Staff accept adds a check per table visit | The card shows the items and total; one tap on Accept both opens the table and sends the order, but it needs a glance at the table, which can mean walking there. The pilot measures the **whole time from request to accepted tap**, not only the tap; the request expiry is 5 minutes; location mode is available for restaurants that prefer no check |
| The owner is too busy to answer requests | Requests have a clear expiry and customers see "Please ask at the counter"; the alarm repeats; a waiter or second device can be present but only the owner answers (D25 keeps move-table only) |
| Location is forgeable in location mode | It is opt-in, labelled honestly, and has caps, a large-order hold, an undo and an abuse fallback; staff accept is the default |
| Location is refused or inaccurate for many customers | The default mode needs no location; in location mode, a plain permission message, accuracy-aware check and an owner fallback; measured in the indoor pilot |
| Normalizing lines touches payments and receipts | Same-totals test on every existing order; do it before the cutover |
| Forged forwarding headers defeat IP rules | One proxy-overwritten header; IP never proves presence; startup check; test S24 |
| Notifications are lost in a crash | Outbox written in the same transaction; retries; duplicate hiding |
| The scheduler stops | A banner after 3 minutes; request-time decisions keep ordering safe |
| Push does not arrive on some phones | The open app with sound and the repeating alarm is the main channel; push is the backup; iPhones need the app on the Home Screen |
| One long-lived Node process is a single point of failure | Already the deployment model; decisions live in the database so a restart loses nothing |
| Owners and staff find it hard to use | Section 9.5 rules, practice table, 10-minute walkthrough, printed guide, usability check in the pilot |
| Owners disagree on routing defaults | Per-category and per-item settings; one-time setup prompt |
| Realtime misses an event | Refetch on reconnect and every 30 seconds |

Success measures (compared before and after in the pilot restaurant): time from order to the first tap on the station screen; taps per order for the owner and the kitchen; the **full time from request to accepted tap, including walking to the table**; number of orders the owner typed by hand; share of requests declined, expired or undone; customer complaints about a wrong table or wrong order; kitchen screen response time.

---

## Appendix A. The original requirements (verbatim)

**New system requirements**

1. Customer Self-Service Ordering: Customers should be able to place their orders directly through the system without requiring staff to take orders manually.
2. Sold-Out Menu Management: Menu items that are unavailable should automatically be labelled as "Sold Out" instead of simply being marked as unavailable. This should be clearly visible to customers.
3. Bulk Order Consolidation: The system should consolidate orders placed by different tables within a specified time interval and notify the kitchen of the combined orders. This will help the kitchen manage order preparation more efficiently.
4. Separate Kitchen and Bar Orders: Orders should be automatically categorised and routed separately to the kitchen and bar, ensuring that each department receives only the relevant orders.

Overall objective: to reduce kitchen workload and order preparation time, improve order management efficiency, minimise communication delays between staff and departments, and enhance the overall customer dining experience.

**Potential issues and security concerns**

1. Unauthorised access through previously scanned QR codes: a customer who has scanned the QR code at a particular table previously may still be able to access the ordering page even after leaving the restaurant or moving to another location.
2. Remote access to table ordering URLs: once a customer has scanned the QR code, they may be able to save or share the URL and access it from a different location without physically being present at the restaurant.
3. Unauthorised orders from outside the table: someone who is not physically seated at the assigned table could access its ordering page and place orders on behalf of that table, potentially resulting in confusion, unwanted orders, or misuse of the system.

Recommended considerations: implement session-based access with an expiry time for each table; restrict ordering access to active table sessions; consider requiring staff approval or verification before activating a table's ordering session; provide an option for staff to close or reset a table session once customers leave; consider additional verification mechanisms to prevent remote or unauthorised ordering.

Overall concern: ensuring that only customers currently authorised to use a particular table can place orders through its QR code, preventing unauthorised access and misuse.

Additional constraints given with this request: there is no waiter user any more (later changed by the owner: the waiter role is kept as optional, see D17); some owners want drinks routed to a bar and everything else to the kitchen; other restaurants have no separate bar, so food and drinks both go to the kitchen.

## Appendix B. Requirement coverage

| Requirement | Where it is addressed |
|---|---|
| 1 Customer self-service ordering | sections 7, 8, 14.5; phases 3, 5a, 6 of section 16 |
| 2 Sold-out labels | section 11; phase 1 (and 4 for the kitchen toggle) |
| 3 Bulk consolidation | section 13; phase 7 |
| 4 Kitchen and bar split | section 12; phases 2 and 4 |
| Concern 1 old scans | T1; sections 7.2, 7.4 |
| Concern 2 remote use of the URL | T2, T19; sections 7.1 to 7.3 |
| Concern 3 orders from outside the table | T3, T5, T17, T22; sections 7.2 to 7.5, 7.10 |
| Staff approval or verification | the default start mode "staff accept" (7.2, D19), owner requests in 7.5 |
| Staff can close or reset a session | 7.4, 7.5, 9.1 |
| Expiry time per table | 7.4 (idle and empty timeouts) |
| No waiter needed | section 5 (the role is kept as optional, but nothing depends on it); decisions D2, D3, D17 |
| Restaurants without a separate bar | `separate_bar` off sends all lines to the kitchen (12.1) |

## Appendix C. The owner's answers (2026-11-14)

| Topic | Answer, in the owner's words (summarised) | Effect on this plan |
|---|---|---|
| Staff approval | Customers should order directly; approving each table is extra work for staff; find a workaround | Revision 2 tried location check-in. After the team's review, revision 3 makes it a per-restaurant setting with staff accept as the default (D19) |
| Remote link and other tables | Use geofencing or a location check; the other-table case must also be handled | Location mode and the optional hint; the review showed location is a browser claim, so it is not the default proof (T19) |
| Wi-Fi | Not all restaurants have Wi-Fi and guests may not join it | Left out of the first release (D18) |
| Groups | Everyone at a table can scan, view and add items; decide who makes the final order | Shared list; the captain admits friends; who can send is a setting (D15) |
| Different browser | What if someone uses another browser on the same phone? | A cookie identifies a browser, not a phone; the design tolerates duplicates (7.7, T18) |
| Roles | The owner closes tables and handles bills; kitchen starts and completes; the owner marks served; customers must not mark anything | D2, D3; no cashier |
| Combining | Do not delay orders; combine within 5 minutes | D5, D6 |
| Idle meaning | "Idle" means ordered earlier but not yet paid | 7.4 wording |
| Opening hours | Not needed if geofencing is implemented | D11 dropped (staff accept and the location mode cover it) |
| Cancel | Yes until the kitchen starts it | D9 |
| Sold out | Show Sold out until the owner resets it; no automatic reset | D10 |
| Total | Yes, show it | D12 |
| Notifications | Sound and push; the interface must be smooth because staff are very busy and not technical | D14, sections 9.5, 9.6, 10 |
| Ease of use | The captain flow is good but must be easy for customers and the owner | Sections 8.3, 9.5, 9.6 |
| Waiter role | Keep it, do not remove it completely | D17, section 5 |
| 2-hour idle lock | It can be considered | D8 answered |
| Team review (revision 3) | Rewrite with all the review fixes and adopt KezangLoday's per-restaurant setting | This revision; D19 answered |

### Further answers (2026-11-16)

| Topic | Answer, in the owner's words (summarised) | Effect on this plan |
|---|---|---|
| Match phrase | A phrase is a poor experience in a busy restaurant. Staff can see whether people are at the table and reject a request if nobody is | Removed (D31). The owner looks at the table; the risk is T23 |
| An occupied table | If the table is already booked, a request from someone else goes to the captain, who approves or rejects | Already how joining works (7.3), with the owner as fallback after 60 seconds |
| Names | People must add a name so the table knows who ordered, with a simple message saying why; the name must not be stored, and must be removed once the table is clear; the owner and kitchen must not see names, only the dishes | D32, 8.3, 14.3, T24, S44, S45 |
| Captain message | The captain must be told clearly that they are the captain | Captain message in 8.3 |
| Invite link or QR | Not needed; keep the Allow flow where the friend scans the table QR | Removed (D33) |
| When to ask for the name | Menu viewing stays open; the name is needed only when ordering | Asked when a phone starts or joins the shared list (the first Add), never for browsing |
| Undo time | 5 seconds is too short; 10 or 15 | 10 seconds, a setting from 5 to 15 (D34) |
| How a real group orders | The group sits, reads the menu and decides together, then one person gives the final order; staff check once | The shared draft, the captain's first Send, the one staff check (D31, 7.2) |

## Appendix D. How each review comment was handled

This table lists every point from the three reviews of revision 2 and where revision 3 deals with it. Reviewers: please confirm or object.

Rows in the sections below record how each point was handled **in the revision it was answered in**. Revision 9 changes some of those answers (the match phrase, the invite link, names, the undo time). The next table lists the affected points; reviewers, please confirm or object to the new handling.

### Revision 10: reviews of revision 9 (Hemanthlepcha, dnamgyal00, commit 73d9eec)

| Point | How revision 10 handles it |
|---|---|
| Hemanthlepcha 1: a name leaks to non-members on the "already has an order from Karma" screen (7.2, 8.1; contradicts T24) | The screen and the waiting message name nobody; the join endpoint returns no names to a phone that is not admitted (7.2, 7.3, 8.1, 8.3, T24, E99, S49) |
| Hemanthlepcha 2 (dnamgyal00 agrees): a join while awaiting staff breaks the list lock and the content hash (T21, E66) | The merge waits until the owner accepts or the request expires (after a Decline the session is closed and nothing merges); the content being decided never changes (7.2, 7.3, E94, S47, S50) |
| Hemanthlepcha 3 (dnamgyal00 agrees): "deleted when the table closes" depends on the scheduler; names stay and a new draft is blocked until the tick | Expiry is enforced where it is read: customer endpoints return nothing for an expired session, the Add endpoint closes an expired session (clearing names in the same transaction) before it inserts, a late tick changes nothing (7.4, 14.3, E101, S45, S51) |
| Hemanthlepcha 4: 7.8 step 2 rejects every draft and awaiting member | "Live (draft, awaiting staff or open) and not expired" (7.8) |
| Hemanthlepcha 5: the owner cannot choose between "Guest 1" and "Guest 2" | Every phone shows "You are Guest N"; the owner's cards show the same number (7.3, 8.1, 9.1, 14.3, E100) |
| Hemanthlepcha 6: squatting is not bounded by 5 drafts per 10 minutes; the fallback card needs one tap | "Give the table to this phone" in one tap; the remaining cost is stated (T17, 7.5, 9.1, E92, E102, S52). The owner accepts the residual risk |
| Hemanthlepcha minor: Decline deletes the whole list | The dishes stay in the captain's own My list on that phone; names are deleted on the server (7.2, E97) |
| dnamgyal00 P2 1: the "every mode" empty timeout conflicts with the draft lifetime | The empty timeout applies to open sessions only; a draft follows the draft rules (7.4, E82, S35) |
| dnamgyal00 P2 2: T23 does not limit an accepted remote captain to one unwanted order | T23 says plainly that it can keep ordering until removed and what actually bounds it; E103 and S52 added (T23) |
| Both: invite-link removal confirmed; match-phrase removal accepted as the owner's decision | No change |


### Revision 9: earlier answers that changed

| Earlier point | What revision 9 does |
|---|---|
| dnamgyal00, re-review of revision 5, [P1] 2: Accept must identify the requesting browser (answered with the match phrase, D27) | **The phrase is removed** by the owner's decision (D31). Accept is one tap on a card that shows the table, the dishes and the total; the owner looks at the table. The remaining risk (a remote person asking for an occupied table) is T23, limited by the 2-minute undo, per-table limits and the owner's fallback to assign the captain or reset. **Please confirm or object.** |
| Hemanthlepcha, revisions 6 and 7, point 3: the phrase makes the first order more than one tap | Moot: the phrase is gone, the first order is one tap again. |
| Hemanthlepcha, follow-up on revision 3, point 7: the invite link is a secret in a URL | Moot: **the invite link and QR are removed** (D33). No token is ever in a URL (T9); T22 and S37 are removed. |
| KezangLoday: invite links expire after about 30 minutes | Moot, for the same reason. |
| dnamgyal00, review of revision 2, point 3 (captain handover) and T17 squatting | A draft now exists before staff approval, so squatting returns in a milder form (nothing reaches staff or a station from a draft). T17 lists the protections: a draft ends after 30 minutes without activity or 60 in total, the owner is asked after 60 seconds about a join, and the owner can assign the captain or reset. **Please confirm that this is enough.** |
| KezangLoday: anyone in the group can send, with no leader rule | Kept for later rounds (setting, default anyone). **The first order is always sent by the captain** (D15, D31). |
| Optional names with Skip (KezangLoday, section 3) | Names are required and deleted when the table closes (D32). |


### Hemanthlepcha

| Point | Handling |
|---|---|
| Waiter appears on about 121 lines in 30 files, not 99 in 22 | Corrected in F5 and the summary |
| 20 check-ins per IP per hour will refuse real diners behind shared Wi-Fi or carrier addresses | Dropped. Limits are per business, table, session and device; a high IP backstop only when the IP is trusted (7.10, D21) |
| The 10-minute "nothing sent" timeout and the lost basket | Basket edits count as activity, there is a 30-minute hard cap, and unsent lines are kept for 30 minutes (7.4) |
| A first captain is accepted without in-restaurant proof | Said plainly (T17, 7.2). In the default staff-accept mode a person chooses the first captain |
| D7, D13, D16 | Agreed; D16 needs a waiting message and a timeout, now in 7.5 and 8.1 |

### Hemanthlepcha, review of revisions 6 and 7 (commit ad59260)

| Point | Handling |
|---|---|
| D29 1. Stopping JSON writes in the same release that switches reads breaks rollback; extend S42 with data created by the new version | Dual-write continues through the read switch and stops only when the rollback target also reads the rows; S42 now runs the previous version against data the new version created and edited (14.9, S42, D29) |
| D29 2. Migrations 018 and 020 are classified wrongly; `completePayment` and `recordPayment` check only `completed` and have no role check; separate schema from activation; this is an existing weakness for phase 1 or 2 | Verified in the code (F18). Phase 2a (guards on every mutation) ships first; `bar` users and `written_off` are created only once it is the rollback target; S14 and S42 updated; E89 (14.9, F18, D30, section 16) |
| D21 confirmed, with a real-client-IP check for IPv4 and IPv6 through Docker's published ports in S24 | Added to S24; the startup check refuses IP-keyed limits when every client looks like the gateway (14.8, S24) |
| D21: condition (c) should say no other container may join the shared `tohzawasho` network | Added to condition (c) (14.8) |
| 3. The match phrase turns the first order into more than one tap; nothing forces the comparison; the cost wording and the 3-minute expiry do not allow for walking | The card shows three phrases and the owner taps the one the phone shows (mandatory, one tap); the cost wording is corrected throughout; expiry is now 5 minutes; the pilot measures the full time to accept (7.2, 7.5, D27, E90, section 20) |
| 4. Say what the 5-second Undo or a line cancel does to rows already consumed | Undo returns the rows with a version bump; a single-line cancel does not (8.2, 14.3, E88, S43) |
| D28 confirmed; added_by_device_id, resuming only the requesting phone and the join flowchart look right | No change needed |

### dnamgyal00, re-review of revision 7 (commit ad59260)

| Point | Handling |
|---|---|
| Caddy and IP description matches the checked configuration; S24 stays a real-stack requirement | No change needed (kept as is) |
| 1. [P1] Keep JSON writes through the release that switches reads to rows; extend S42 beyond a schema check | Same fix as above (14.9, S42) |
| 2. [P1] Widening an enum does not make its new records safe for the rollback app (`bar` user, `written_off`); ship a compatibility release first; S42 fixtures with those records | Phase 2a and D30; S42 includes `bar` users and written-off orders and exercises the previous version's real guards (14.9, section 16, S42) |
| Agrees with D27 and D28; not approving the whole plan until the D29 rollback paths are covered | Both rollback paths are now covered; please confirm |

### dnamgyal00, re-review of revision 5 (commit 0a4830d)

| Point | Handling |
|---|---|
| 1. [P1] Existing line ids cannot be UUID primary keys; `line_id` is optional; extend S31 with fixtures and line counts | Fresh UUID for every imported line, `legacy_line_id` keeps the old id (null when missing), payments need no remapping (they use `selection_id`, not `line_id`), S31 extended with a `line-...` id, a missing id and identical lines, and checks line counts as well as totals (14.2, 14.8, D28) |
| 2. [P1] Accept must identify the requesting browser, not just an occupied table; keep identity visible when requests merge; same rule for joins and resumes; add a remote-vs-genuine scenario | Per-request match phrase on both screens and part of the acceptance workflow; separate rows with separate Accept, never "accept all"; applies to joins, resumes and takeovers; E84 and S38 added (7.2, 7.5, 8.1, 9.1, T3, T5, 14.3, D27) |
| 3. [P2] Two members must consume the same shared basket only once | A send names the reviewed rows and versions and consumes them atomically; second send gets "Already sent"; later edits excluded; E78 updated and S39 added (8.2, 14.3, 14.5) |
| 4. [P2] Preserve who added each line after the basket is sent | `added_by_device_id` on every line with no foreign key (so pruning never deletes billed history); cancel rights follow it; E85 and S40 added (8.2, 14.2, 14.5) |
| 5. [P2] Resume restores every former browser, including ones that left | Only the requesting phone is reauthorized; others join again; E86 and S41 added (7.4) |
| Lease expiry: a slow worker can outlive the lease; revise S36 | 20 rows per batch, 10-second send timeout, 2-minute lease, completion conditioned on the claim generation, at-least-once wording; E87 added and S36 revised (14.8) |
| Join flowchart sends an allowed join straight to the stations | The arrow now returns to reviewing Our order and then Send (7.2) |

### Hemanthlepcha, follow-up (smaller points, of revision 3)

| Point | Handling |
|---|---|
| 4. The outbox worker breaks the plan's own lock rule; use a lease; the tick should use `pg_try_advisory_xact_lock` | Lease-based claiming with the send outside any transaction, and a transaction-level advisory lock only for the short claim step (14.8, S36) |
| 5. The estimate does not match the phase table (34 to 37 days) | The estimate now says about 7 weeks for everything and 5 to 6 weeks for the core without 5b and 8b (section 16) |
| 6. Joining is described two ways; what happens to a friend's My list | Send is the one trigger; on Allow the My list merges into Our order and nothing is sent automatically (7.3, 8.1, E69, E83) |
| 7. The invite link is a secret in a URL (against T9) | Swapped for a cookie and redirected to a clean URL, `Referrer-Policy: no-referrer`, token kept out of logs, 30-minute expiry (7.7, T9, T22, S37) |

### KezangLoday, re-review of revisions 3 and 4

| Point | Handling |
|---|---|
| Every point handled; agrees with D20 to D26 | Recorded in section 17 |
| A 5-second Undo on Decline | Added (7.2, E72) |
| The waiting screen: table number large and "Show this screen to any staff member" | Added (8.1) |
| Optional: invite links expire after about 30 minutes, captain can create a new one | Adopted (7.3, 7.7, 14.3, T22) |

### Hemanthlepcha, second review (of revision 3, commit 606986e)

| Point | Handling |
|---|---|
| 1. After an idle close, a former member can resume from anywhere; T1 says "the old cookie is useless" | Resume is now a `resume` request that needs one owner tap; no silent recovery; T1, 7.4, 7.5, 8.1, E51, E73, E81, S3, S27 and S33 updated |
| 2. A cookie-less request flood bypasses the per-device limit, uses up the restaurant-wide cap, blocks every real table and keeps the alarm going | Caps are per table (5 per 10 minutes); repeat requests merge into one card; request alarms repeat at most 3 times; a restaurant-wide flood raises one notice and never blocks; the remaining risk (one table can still be kept from getting through) is listed in T5 and E71; S34 added |
| 3. "Staff-accept sessions are never empty" is not true after an Undo or a cancel | "Empty" means no non-cancelled lines in every mode, with its own expiry (10 minutes of inactivity, 30 in total); the empty tab is closed at Nu. 0; 7.4, 14.1, E82 and S35 added |

### dnamgyal00

| Point | Handling |
|---|---|
| F15 should cite `proxy.ts` (L90 to L95), not `CLAUDE.md` | Corrected in F15 |
| 1. Define the trusted client-IP boundary; add S24; refuse IP presence checks when untrusted | 14.8, T20, S24, D21; Wi-Fi left out of the first release |
| 2. Location is a browser claim; state it in T1, T2, T5, T17, T19 and the acceptance criteria; define business-wide caps; large-order rule by quantity and value | Threat model rewritten; caps and abuse fallback in 7.5 and 7.10; large-order rule in 7.10; acceptance criteria in section 16 |
| 3. The 30-second handover lets a guest become captain | Removed. Takeover needs the captain's Allow or the owner's approval (7.3, S19) |
| 4. Idle recovery conflicts with the unpaid-tab rule; define closure reasons; keep the basket | Closure table with bounded recovery, unpaid-tab rule for new phones only, basket kept (7.4, S27) |
| 5. Repeated unknown locations; request expiry, cancellation and scope | Request mechanism with expiry and content binding; optional bounded grace period (7.2, 7.5, S26) |
| 6. Test indoor location on about 10 phones first | A pilot before phase 5b (section 16) |
| 7. Name the scheduler; make notification work recoverable | 14.8, D22, S29 |
| 8. SQL: tenant-scoped queues, staff idempotency, owner location accuracy and map, Wi-Fi setup, availability caching | 14.1, 14.2 (composite keys, `business_id`, separate request-id scopes, content hash), 11.2 and 14.5 |
| 9. A write freeze does not guarantee zero unpaid orders | Drain before export and a preflight check that stops the cutover (14.8, D23, S31) |
| 10. "Waiter unchanged" conflicts with move-table | The matrix keeps the waiter's move-table (section 5, D25) |
| 11. "We use your location once" is not true | New wording; no coordinates in logs or error reports (8.3, T16, S22) |

### KezangLoday

| Point | Handling |
|---|---|
| Location is a browser claim and does nothing against someone in the restaurant | Accepted; threat model rewritten (section 6) |
| Staff accept once, then the table runs itself; make it a per-restaurant setting | Adopted: section 7.1, D19. Staff accept is the default |
| Pay first for cafés and fast food | Reserved, with the missing piece named (a way to confirm payment); D20 |
| Joining without a code: invite QR or link, or "Allow" on the host's phone | Section 7.3 |
| Remove the captain role and its handover | The role is simplified rather than removed: in staff-accept mode anyone admitted can send and takeover is not needed; the captain admits, removes and invites. Location mode keeps captain-only sending as a setting |
| Names asked once with Skip; shared list grouped by person; confirm before removing a friend's item; no duplicate warnings; 5-second undo | Sections 8.1 and 8.2 |
| Wi-Fi check trusts a forwardable header; CGNAT | Dropped from the first release (D18, D21) |
| D7 agreed; ship phases 1 and 3 first; generated subtotal; no foreign key on `menu_item_id` on purpose; compare every historic total; short transactions | 14.2, section 16 |
| D13 agreed; keep the order-level note | 8.2 |
| D10 agreed | Recorded in D10 |
| Two owner devices answering at once: first wins | 7.5, 9.5, E67 |
| The menu redesign on `ui/new-design` | Noted in 8.3 |
| 4 to 5 weeks looks tight; sound and alarm before push | Estimate raised to 5 to 6 weeks; sound and alarm first (section 16, D26) |
| Main question for the owner: is one tap per group acceptable? | Answered by the owner: adopt the setting (D19) |
