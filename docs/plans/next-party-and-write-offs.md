# Plan: seat the next group without waiting for the last one to pay, record write-offs, confirm declines, show who is at the table

Status: **proposal for review, revision 2. This document contains no code.**
Base: `development` at `81e988b` (all line references are to that commit).
Written 2026-12-01 from the owner's walk-through of a real restaurant evening and a local simulation of it (Appendix A).
Reviewer: dnamgyal00 (revision 1, changes requested; Appendix C shows how each point was handled).
Related plan: [customer-self-service-ordering.md](customer-self-service-ordering.md) (sections 7.2 to 7.5 and T24 are the ones this plan changes).

> **Owner decisions of 2026-12-01** (section 2 has the full list):
> 1. A table is no longer held by one bill. **Each group of guests gets its own bill**, shown by table and the time the group started ("Table 1 · since 3:30 pm"). The next group can sit down and order while the last one is still paying at the counter.
> 2. A new group that scans the QR is offered **"Start a new order"** only when **everything the group before it ordered has been served**. While that group is still eating, the only way in is **"Ask to join Pema"**, as today.
> 3. **"Close" is removed** from the owner's table card. **"Seat the next group"** takes its place.
> 4. **Write-offs are recorded in Transactions**, with the amount, the reason and who did it.
> 5. **Declining asks for confirmation** first. The Undo toast is removed.
> 6. **A decline never blocks a phone.** The group gets its list back and can send it again themselves; they do not have to go to the counter.
> 7. **The owner sees who is at each table**: every guest's name, which one is the captain, and when each joined. This reverses the earlier rule that staff never see a name (plan T24) for the owner only; names are still deleted when the table closes (section 3.7).
> 8. **When a group's visit ends** (paid, written off, reset), its phones **leave the table**: the open browser tab turns into the restaurant's menu, view only, with no table and no ordering. An old tab opened later at home cannot start an order for that table (section 3.8).

### What changed in revision 2

| Area | Revision 1 | Revision 2 (this file) |
|---|---|---|
| Who is at the table | Staff see guest numbers only | **The owner sees names, the captain and join times** on Requests (3.7, new PR 6, migration 040) |
| Accepting over an unpaid bill (review P1) | The old "continue / write off" answer had no bill id, and the old write-off touched every unpaid bill at the table | **Every answer names the bill it is about.** An answer that does not, from an older screen, is accepted only when the table has exactly one unpaid bill, and otherwise refused with nothing changed. No write-off is ever table-wide (6.3) |
| Settling sessions left behind (review P2) | Only the expiry rule knew about `settling` | **The expiry sweep (PR 3) and the QR replace and archive trigger (migration 041) close settling sessions too**, and every query that lists live sessions is classified (6.1, 4.3) |
| Three declines | Called an abuse limit | **Dropped.** The group can start again straight away anyway; abuse is limited by the owner's Accept and the existing per-table caps (D10) |
| "Seat the next group" with dishes not served | Open question | **Allowed, with a warning that names the dishes; they stay on the group's bill** and the kitchen keeps making them (D13) |
| Section 9 questions | Open | **Answered** with the reviewer's recommendations (D8 to D11, D13, D14). The owner can still overrule any of them |
| A finished visit's browser tab | Not covered | **The tab leaves the table when the visit ends** and becomes the restaurant's view-only menu (3.8, new PR 7) |
| Migration numbers | 039, 040 | 039 write-offs, **040 guest join times**, **041 several bills** |
| Estimate | 11.5 to 15 days | **14.5 to 19.5 days** (PR 6, PR 7 and the review fixes) |

## 0. Summary

| # | Change | PR | Database change |
|---|---|---|---|
| 1 | Decline asks "Are you sure?"; no phone is blocked; the group gets its list back and can send again | PR 1 | none |
| 2 | Write-offs keep their amount, reason and author, and are listed on the Transactions page; any bill can be written off from the Tables screen | PR 2 | 039 (expand) |
| 3 | Every service, query and trigger finds a group's bill by the bill, not by the table; every answer names its bill | PR 3 | none (code only) |
| 4 | The staff screens show one card, ticket and label per bill ("T1 · 3:30") | PR 4 | none (code only) |
| 5 | Two bills at one table: the new group's start screen, the owner's "Accept as a new bill", "Seat the next group", the staff "Start a new bill" | PR 5 | 041 (drops the one-bill rule) |
| 6 | The owner sees each table's guests by name, the captain and when each joined | PR 6 | 040 (expand) |
| 7 | When a visit ends, its phones' tabs become the restaurant's view-only menu, with no table | PR 7 | none |

Release order: **PR 1, PR 2, PR 6 and PR 7** can ship at any time. **PR 3 and PR 4** ship together and change no data. **PR 5** ships in a later release than PR 3 and PR 4. Because the code that can *read* several bills, and refuse any answer that does not name its bill, is live before any code can *create* a second bill, a rollback is always safe and no on/off switch is needed (section 5).

Estimate: about **14.5 to 19.5 working days** in total (section 7).

---

## 1. The problems (seen in the local simulation)

The full run is in Appendix A. Table P162 on the seed restaurant, phone ordering on, the owner on Orders → Requests.

| # | What happens today | Why | Where |
|---|---|---|---|
| P1 | Group 2 sits down while group 1 is at the counter. After typing a name, group 2 is told "Table P162 already has an order" and the **only button is "Ask to join Pema"** | One live session per table | `table_sessions_one_live_per_table` (`db/local/017_table_sessions.sql:42`), `startDraft` (`lib/sessions/service.ts:554-559`) |
| P2 | Pema is at the counter, so nobody answers. The owner sees the join request only **after 60 seconds** (72 s in the run) | Joins reach the owner after the captain has been silent for 60 s | `JOIN_OWNER_AFTER_SECONDS` (`service.ts:37`) |
| P3 | The owner's workaround is Requests → Close, then group 2 orders again. The owner's card then says "This table has an unpaid tab of Nu. 230" and offers only **"Add to that tab"** (group 2's food on group 1's bill) or **"Write it off"** (group 1's unpaid bill thrown away). There is no "keep both bills" | One unpaid bill per table | `orders_one_pending_order_per_table_idx` (`db/local/001_schema.sql:193`), `decideFirstOrder` (`lib/sessions/first-order.ts:425-441`) |
| P4 | If the owner picks "Add to that tab", group 1 pays for group 2's food, and when group 1 pays, **group 2's session is closed** too | Payment closes every open session at the table | `orders_close_session_on_payment` (`db/local/018_order_write_off.sql:84-98`) |
| P5 | The buttons read "Add to that tab · Nu. 230.00" and "Write it off · Nu. 230.00". The amount is the **new** order's, which reads like the old bill's | Label | `components/requests/TableRequests.tsx:248,266` |
| P6 | Decline is one tap with no question. The group's phone is **blocked for 24 hours**, its list is deleted, and it sees the plain menu with a 6-second toast "This order was closed" | Decline blocks the device | `first-order.ts:349-352` (`BLOCK_HOURS = 24`), `useSharedOrder.ts:130` |
| P7 | The Undo toast appears only after the server answers (2 to 7 s on the dev server), lasts about 9.6 s against a 10 s server window, and is lost if the owner leaves the page | Toast-based undo | `TableRequests.tsx:146-165` |
| P8 | A write-off is **not on the Transactions page** at all, and for "Cancel and write off unpaid bill" **the amount is not kept on the bill**: the bill ends at Nu. 0 with the reason `empty`, the same as a bill that really was empty. The amount and the owner's note are only in the internal event log | Transactions reads `payments` only; reset cancels the lines before writing off | `getPaymentHistory` (`lib/actions/payment/actions.ts:318-516`), `closeTableSession` (`service.ts:1193-1216`) |
| P9 | A bill taken by a waiter (no phones) **cannot be written off from any screen**: the write-off action exists on the server but nothing calls it | No UI caller | `writeOffUnpaidTab` (`lib/actions/session/actions.ts:358`) |
| P10 | The owner's "Tables ordering" card shows "Guest 1 (holds the table)", "Guest 2". The owner cannot tell who is sitting there, who started the order, or since when | Names are never sent to staff (plan T24) | `readStaffSessions` (`service.ts:1095-1111`), `TableRequests.tsx:379-404` |
| P11 | After a group has paid, each phone still has the table's page open (`/t/<token>`). Opened again later, even at home, it is a live table: Add starts a new order for Table 1. Only the owner's Accept stands in the way | A table's link is a plain, permanent URL; the phone is simply no longer a member, which looks the same as a phone that never ordered | `app/t/[token]/page.tsx`, `readMemberView` (`service.ts:954-976` answers `none`), `useSharedOrder.ts:130` |

---

## 2. Decisions

Owner decisions of 2026-12-01:

| # | Decision |
|---|---|
| D1 | A group's bill is its own. A table can have **several unpaid bills**, each labelled by the table and the time its group started. |
| D2 | A new group is offered **"Start a new order"** (first) and **"Join Pema's table"** (second) **only when everything the group at the table ordered has been served**. Before that, the only way in is "Ask to join Pema", as today: in real life nobody scans the QR of a table where people are still eating. |
| D3 | **"Close" is removed** from the owner's "Tables ordering" card. **"Seat the next group"** replaces it. |
| D4 | **Write-offs are listed on the Transactions page**, with their amount, reason, who did it and the table. |
| D5 | Every **Decline asks for confirmation** first; the Undo toast is removed. |
| D6 | **A Decline never blocks a phone.** The group gets its list back and can send it again themselves. The message does not send them to the counter (this case is rare). |
| D7 | No production restaurant uses phone ordering yet, so no per-restaurant switch is needed for this work (section 5 explains why a rollback is still safe). |
| D12 | **The owner sees who is at each table**: names, the captain and when each guest joined (3.7). |
| D15 | **When a group's visit ends, its phones leave the table**: the tab shows the restaurant's menu as usual, but not at any table, and cannot order (3.8). |

Adopted on the reviewer's recommendation (revision 2). The owner can overrule any of them:

| # | Rule |
|---|---|
| D8 | Bills written off automatically at Nu. 0 (an empty bill cleared by the system) are **not listed** on Transactions. |
| D9 | "Nobody here?" **keeps** its 24-hour block: it is an explicit owner action for a table where nobody is sitting, not a mistake, and the owner can lift it ("Let it back in"). |
| D10 | **No limit on declines per group.** Revision 1 proposed closing the group's order on the third Decline; as the reviewer noted, the group could start a fresh order at once, so it limited nothing. Abuse stays limited by what exists today: every first order needs the owner's Accept, and a table allows at most 5 new orders and 5 join asks per 10 minutes (`service.ts:38-41`, `561-566`, `659-667`). |
| D11 | "Add to the 3:30 bill" is offered on the owner's card **only when that bill has no group ordering by phone** (a waiter took it, or its group's session has ended). A group that is still ordering by phone should be joined instead. |
| D13 | "Seat the next group" is allowed **while dishes are not served yet**, with a warning that names them. They **stay on the group's bill**; the kitchen keeps making them and the waiter serves them. |
| D14 | The **"since" time is when the owner accepted the group's first order** (`table_sessions.first_sent_at`), not when the draft started. |

---

## 3. Design

### 3.1 Words used in this plan

- **Group**: the people who sat down together. In the database, one `table_sessions` row (draft → awaiting_staff → open → closed) and the phones in it.
- **Bill**: one `orders` row with `payment_status = 'pending'`. A group's bill is `table_sessions.order_id` (added in migration 021, set when the first order is accepted).
- **Settling**: a new session status. The group has finished ordering and is paying. Its bill stays open; its phones can see the bill and the dishes but cannot send.
- **Ordering group**: a session that is draft, awaiting_staff or open. **Live group**: an ordering group or a settling one.
- **"Since" time**: when the group's first order was accepted (`table_sessions.first_sent_at`, D14). For a bill a waiter took without phones, the time of its first dish (`min(order_items.placed_at)`). `orders.created_at` is **not** used: its default is a timestamp without a zone (`001_schema.sql:186`; see the note in `028_practice_table.sql:84`).

### 3.2 A new group arrives at a table (guest phone)

The group's phone scans the QR and taps Add on a dish. It is asked for a name as today. Then:

| What is at the table | What the new phone sees |
|---|---|
| Nobody, or only bills with no ordering group | It starts its own order, as today ("Your name for this table" → Continue) |
| An ordering group whose dishes are **not all served**, or who still has dishes in Our order, or who is waiting for the owner | Today's screen: "Table 1 already has an order. Pema started this order." → **Ask to join Pema** (D2) |
| An ordering group whose dishes are **all served** | "**Table 1: are you a new group?** The people here before you have finished eating." Two buttons: **Start a new order** (primary) and **Join Pema's table** (secondary) |

"All served" is decided on the server, from the older group's own bill, at the moment the phone asks:
- its bill has at least one served dish;
- no dish on it is waiting, being prepared, ready or held for the owner;
- the group has no request waiting (a first order, a large order);
- its shared list ("Our order") is empty.

The phone learns only "all served: yes or no" (no dishes, no amount); the captain's name is already shown on this screen today (decision of 2026-11-23).

"Start a new order" starts a **draft** next to the older group. The older group keeps ordering if it wants to, until the owner accepts the new group's first order (3.3). The new group's first order always goes through the owner's Accept, so a wrong tap costs nothing.

### 3.3 The owner's Requests screen

**A first order from a table that already has a bill** (replaces the card in P3/P5):

```
┌───────────────────────────────────────────────┐
│ Table 1 · New group                First order │
│ From Karma's group (2 guests) · asked 1 min ago│
│ 1 × Ema Datshi                       Nu. 200.00│
│ ┌───────────────────────────────────────────┐ │
│ │ The group here since 3:30 pm has an unpaid│ │
│ │ bill of Nu. 230.00. It stays open until   │ │
│ │ they pay.                                 │ │
│ └───────────────────────────────────────────┘ │
│ [   Accept as a new bill · Nu. 230.00       ] │
│ [   Add to the 3:30 bill · Nu. 230.00       ] │  ← only under D11
│                   Decline                      │
└───────────────────────────────────────────────┘
```

- **Accept as a new bill**: the new group's dishes go on a new bill. If the older group is still ordering, it becomes **settling** in the same transaction (its phones stop sending; its bill and any dishes still being made are untouched).
- The amount on each button is the new order's total at the rates of the bill it goes on. The older bill's amount is in the sentence above, never on a button (fixes P5).
- **"Write it off" leaves this card in PR 5**, when "Accept as a new bill" arrives. Until then it stays, bound to the bill it names (6.3). Writing off a bill is then done on that bill's own card (3.6), with a reason.

**The "Tables ordering" card** shows the group's time, bill and guests (3.7), and loses Close:

- **Seat the next group** opens a confirmation: "Table 1's group (since 3:30 pm) stops ordering from their phones. Their bill stays open; take payment at the counter as usual. The next group can scan and start a new order." When dishes are not served yet it adds, in bold: "**2 dishes are still being made for this group (1 × Ema Datshi, 1 × Suja). They stay on their bill.**" (D13). The session becomes settling.
- A settling group is shown under its table as "**Paying** · since 3:30 pm · Nu. 230.00" with its guests and only **Cancel and write off this bill**. It disappears when the bill is paid or written off.
- Every write-off on this card acts on **that group's bill only**, never on another group's bill at the same table.

**What the older group's phones see when they are settling**: the bill and the dishes, read-only, with "Your order is closed. Pay at the counter when you are ready." If they want one more dish, a waiter adds it to their bill (3.4). Every endpoint that changes something (the shared list, Send, join answers, removing a member) refuses a settling group with `reason: "settling"`; the reads keep working.

A settling session ends when its bill is paid or written off, when the table's QR is replaced or the table archived, or after `session_idle_minutes` (120 by default) even if its phones never ask again (the expiry sweep, 6.1). Its names are cleared then, as for every close.

### 3.4 The staff screens (Orders → Tables, Add order, kitchen and bar, receipts)

- **Orders → Tables**: one card **per bill**. A table with two bills shows two cards next to each other: "Table 1 · since 3:30 pm" and "Table 1 · since 4:30 pm". The occupied count stays "tables occupied" (a table with two bills counts once).
- **Add order on a table that has a bill**: the panel asks "**Add to the 3:30 bill**" or "**Start a new bill**". Today it can only edit the one bill ("This table already has an active order. Use edit instead.").
- **Kitchen and bar**: a ticket's table label gets the time **only when its table has two or more open bills**: "T1 · 3:30" and "T1 · 4:30". With one bill nothing changes ("T1"), so the screens stay as simple as they are. A Bulk group lists the two bills separately ("T1 · 3:30 ×1, T1 · 4:30 ×2") and never merges their notes.
- **Moving a bill to another table** ("Switch table"): allowed into a table that already has bills. Refused, in plain words, only when **both** tables have an ordering group: "Table 2 has a group ordering from their phones. Move this bill after one of the groups has finished." The bill's own group moves with it (and only that group).
- **Receipt**: unchanged. A receipt is already per bill and carries its own order reference (`app/receipt/[paymentId]/page.tsx:99-120`).
- **Names**: none of these screens show guest names (3.7 is the owner's Requests screen only).

### 3.5 Declines (PR 1)

Every Decline button (first order, large order, join request, continue a tab) opens the existing `ConfirmDialog` (`components/ui/ConfirmDialog.tsx`) before anything is sent:

| Card | Dialog title | Dialog text | Buttons |
|---|---|---|---|
| First order | Decline Table 1's order? | The guests get their list back and can send it again. | Keep it · **Decline** |
| Large order | Decline this order from Table 1? | The table gets the dishes back to split the order. | Keep it · **Decline** |
| Wants to join | Say no to Sonam at Table 1? (with PR 6; "guest 3" before it) | They are told and can ask again. | Keep it · **Say no** |
| Continue the tab | Say no to the group at Table 1? | Their earlier bill stays unpaid. They can start a new order. | Keep it · **Say no** |

On the server, **a declined first order goes back to the group as a draft** instead of closing the table (D6). This reuses what already happens when the owner does not answer in time (`returnFirstOrderToDraft`, `service.ts:185`):
- the request becomes `declined`; the held submission is cancelled; the dishes return to Our order, unlocked, with their version bumped (so an old Send is refused);
- the session goes back to `draft` and keeps the same captain and members;
- **no phone is blocked** (the `blocked_until` update in `first-order.ts:349-352` is removed);
- there is no limit on how many times a group can send again (D10).

The captain's phone shows, in the order bar, where it stays until the next Send: "**The restaurant didn't accept this order.** Check your list and send it again." (No "ask at the counter".) A member's phone shows the same. The expiry case keeps its own words, "We couldn't confirm your table in time. Send your order again.", so the guests can tell the two apart. To tell them apart, the member view gains `lastFirstOrder: "declined" | "expired" | null`.

What is removed: the Undo toast (`TableRequests.tsx:146-165`) and `UNDO_TOAST_MS`. The server keeps answering `undo_decline` for one release (an owner screen from the previous build may still send it): it answers "That was already answered." once the group is a draft again. The `undo_seconds` setting stays: the stations and the owner's dish status still use it.

Also in PR 1, the join-decline screens drop "or ask at the counter" (`TableGate.tsx:100,103`): "The restaurant said no. If that was a mistake, ask to join again."

### 3.6 Write-offs (PR 2)

**Every write-off keeps what it threw away**, on the bill itself:
- `written_off_amount`: the bill's total at the moment it was written off;
- `write_off_note`: the owner's reason (required, 3 to 200 characters, as today);
- `write_off_dishes`: how many portions were waiting, being prepared, ready and served (the numbers the write-off dialog already shows);
- `written_off_by` and `written_off_at`, as today.

The write-offs that a person does all fill them:

| Path | Today | After |
|---|---|---|
| "Cancel and write off unpaid bill" (`closeTableSession`, reset) | Lines cancelled, bill at Nu. 0, reason `empty`, amount only in the event log | Amount, note and dishes captured **before** the lines are cancelled; reason `owner`. It acts on the group's own bill only (PR 3) |
| "Write it off" on a first order (`decideFirstOrder`, `new_party`) | Writes off **every** unpaid bill at the table; no note | Bound to the one bill the card named (6.3) and records the amount (PR 2 and PR 3); leaves the card in PR 5 |
| `writeOffTab` (`lib/sessions/tab.ts:19`) | No screen calls it | Called by a new **Write off** item on the bill's card on Orders → Tables (owner only), with the same dialog and required reason. This is how a waiter-taken bill is written off (P9) |

Empty bills cleared by the system (reason `empty`, Nu. 0, no person) are not listed (D8).

**The Transactions page** lists payments and write-offs together:
- A **Type** filter next to Method: All (default) · Payments · Write-offs. In the URL as `type=all|payments|written_off`, parsed in `lib/utils/transactions-query.ts`.
- A write-off row: Date (when it was written off) · Type "**Written off**" (a muted red badge) · Table "Table 1 · since 3:30 pm" · Amount "Nu. 230.00" shown as not received · Reason. Details: who wrote it off, the reason, the dishes and where they were.
- The header counts both: "12 transactions". Under the filters, one line: "**Received Nu. 4,560.00 · Written off Nu. 230.00**".
- Search also matches the reason and the table number. Choosing a bank hides write-offs (they have no bank).
- Write-offs are **never revenue**. Payments keep their totals exactly as today. No guest name is ever shown here (3.7).

The page reads with one SQL query (`UNION ALL` of `payments` and the listed write-offs, ordered by time, with `LIMIT/OFFSET`) through `query()`, instead of the current JS-side search over up to 5,000 rows. The payment rows keep the same shape (`Payment`), so the receipt link, split details and the participant edit are unchanged.

### 3.7 Who is at the table (PR 6)

**Why.** The owner looks at a table card and cannot tell who is sitting there, who holds the table or since when (P10). When a guest asks at the counter "I'm with Pema's table", or a captain has left, the owner has to guess between "Guest 1" and "Guest 2". Names make the join requests, "Give the table" and "Remove" decisions safe.

**Who sees names.** The **owner only**, on the **Requests** tab of the Orders page. That screen is already owner-only (`requireRole(OWNER_ONLY)` in `lib/actions/session/actions.ts:89-92`, read through `/api/staff/session-board`). Waiters, kitchen and bar keep seeing guest numbers at most. Question 1 in section 9 asks whether waiters should see them too.

**Design.** Clean and quiet: names are the main text, the details are small grey text, no avatars, no colours per guest.

The "Tables ordering" card:

```
┌───────────────────────────────────────────────┐
│ Table 1 · since 3:30 pm             Ordering   │
│ Nu. 460.00 · 3 guests                          │
│ ─────────────────────────────────────────────  │
│ Pema                 [Captain]                 │
│   Guest 1 · started the order 3:28 pm          │
│ Karma                                 Remove   │
│   Guest 2 · joined 3:31 pm                     │
│ Dorji                                 Remove   │
│   Guest 3 · joined 3:40 pm                     │
│ ─────────────────────────────────────────────  │
│ Waiting to join                                │
│ Sonam · Guest 4 · asked 2 min ago              │
│ ─────────────────────────────────────────────  │
│ [Seat the next group] [Cancel and write off]   │
└───────────────────────────────────────────────┘
```

- **Name** in the body text weight; **Captain** as a small neutral badge (the same grey pill as today's "holds the table", renamed); the **guest number** stays, because staff still ask at the table "who is Guest 2?".
- **Joined** is when the guest was let in: for the captain, when they started the order ("started the order 3:28 pm"); for a member, when the captain or the owner allowed them. The captain changes ("Give the table to this phone"): the new captain's line says "captain since 3:52 pm".
- Times are Bhutan time, "3:31 pm". Within the last minute: "just now".
- Guests are listed by guest number. A phone that was removed is not listed. Phones waiting to be let in are listed under **Waiting to join**, by name.
- A name is at most 20 characters (as today) and is cut with "…" on a narrow phone; the full name is in the row's `title`.
- A guest whose name is not available (see "Existing phones" below) shows as "Guest 2".
- A settling group ("Paying") lists its guests the same way, without Remove.

The other cards use the names too:
- **Wants to join**: "**Sonam** (Guest 4) asked to join **Pema**'s table. Pema has not answered." The buttons are unchanged: Allow · Give the table to Sonam · Decline.
- **First order**: "From **Karma**'s group (2 guests)".
- **Continue the tab**: unchanged (the earlier group's names were deleted when its table closed).
- The confirmations name the guest: "Remove Karma (Guest 2) from Table 1?", "Give Table 1 to Sonam?".

**What does not change (privacy).**
- Names stay in **one place**, `table_session_devices.nickname`, and the existing trigger still **deletes them when the session closes** (`017_table_sessions.sql:145`). A settling group keeps its names until it closes.
- Names are **never** put on bills, order lines, receipts, Transactions, analytics, the event log (`table_session_events.detail`), push notifications, the alert bell, toasts, the kitchen or bar screens, or the waiter's screens. Push notifications appear on locked phones, so they stay "Table 1: a guest asked to join".
- Only the owner's board reads them: a new owner-only read next to `readStaffSessions` selects the names; every other staff read keeps its explicit, name-free column list.

**What the guests are told.** The name screen says today "Your friends see it next to your dishes. It is deleted when the table closes." (`TableGate.tsx:51`). It becomes: "**Your friends and the restaurant see it while you are at the table.** It is deleted when the table closes." The guests must be told the truth about who sees their name.

**Existing phones.** Phones that gave a name before this release were told only their friends would see it. So a name is shown to the owner only when the guest gave it under the new words. Migration 040 adds `admitted_at`, which only the new code sets; a phone with no `admitted_at` is shown as "Guest 2" with no name and no time. This affects only the tables that are live during the deploy.

**Data.** Migration 040 (expand): `table_session_devices.admitted_at timestamptz` (nullable). Set to `now()` when a phone becomes the captain (`startDraft`, a resume) or a member (Allow by the captain or the owner), and again when it is given the table (`give_table`). "Waiting to join … asked 2 min ago" uses the request's `created_at`, which exists.

### 3.8 When a visit ends, the phones leave the table (PR 7)

**Why.** A table's link (`/t/<token>`) is printed on the table and never changes. After a group has paid, every phone in it still has that page open. Today the page simply stops treating the phone as a member, which looks the same as a phone that never ordered: opened again an hour later, at home, Add starts a new order for Table 1 (P11). Only the owner's Accept stands in the way. An open tab like that is a temptation, and sometimes just a mistake.

**What ends a visit.** The group's session closes because its visit is over:

| Close reason | Ends the visit? | Why |
|---|---|---|
| `paid` (the bill was paid) | **Yes** | The normal end |
| `unpaid_walkout` (the bill was written off) | **Yes** | The owner cleared the bill |
| `owner_reset` (Cancel and write off) | **Yes** | The owner ended the table |
| `table_replaced` (QR replaced or table archived) | **Yes** | The old link no longer belongs to a table |
| `nobody_there` | **Yes** | Nobody was there |
| `idle` | **No** | The group may still be sitting there and can ask to continue the tab for 6 hours (resume, plan 7.4) |
| `draft_ended`, `empty_timeout` | **No** | Nothing was ever served; the group may well still be at the table |
| `declined` | **No** | A decline returns the group to its list (3.5) |

A settling group (3.3) is still at the table: its visit ends when its bill is paid or written off.

**What the phone does.**
1. The moment the phone learns its visit ended (the table's live stream, or the next poll when the phone wakes up), it shows a short sheet: "**Thank you for dining at Druk Cafe.** Your visit at Table 1 has ended." with one button, **See the menu**. A few seconds later it moves on by itself.
2. The page then **replaces itself** with the restaurant's menu, `/menu/<restaurant>` (`location.replace`, so the table's link is removed from this tab's history). Pressing Back, reopening the tab or restoring it after the browser was closed shows the restaurant's menu, not the table.
3. Phones often unload a background tab and reload it when it is opened again, from its original address. So while the phone is at a table, the tab keeps a small note in its own `sessionStorage` ("this tab was at Table 1 in visit X"). When a tab with that note loads the table's page and the server says visit X has ended, it goes to the restaurant's menu straight away. A **fresh scan** of the QR opens a new tab with no note, so it works exactly as today.

**The restaurant's menu** (`/menu/<restaurant>`, new; `/menu/*` is already a public route in `proxy.ts`):
- The same menu screen as a table, built from the same component the owner's preview already uses without a table (`app/menu-preview/page.tsx` renders `CustomerMenuClient` with no token).
- **No table**: no table number in the header, no Add to order, no shared list, no Call waiter, no join or name screens.
- Sold-out labels as on a table (a no-store read by restaurant instead of by table).
- After a visit ended, a quiet line at the top, until it is closed: "To order again, scan the QR code on your table."
- Cached like the table's page; the restaurant id in the address is the one the old `/menu/<restaurant>/<table>` links already use.

**What the server adds.** The member view (`readMemberView`, `service.ts:954`) answers `{ state: "ended", restaurant, tableNumber }`, instead of `none`, to a phone whose own session closed for one of the reasons above in the last 12 hours. Only the phone that was in that session gets it, so a stranger learns nothing. No name is involved (names are deleted at close, as always).

**What this does not stop.** A person who deliberately types the table's link, finds it in the browser's history list, or photographs the QR code can still open the table and ask to order. That is a choice, not a temptation, and it still meets the owner's Accept on the first order. Proving that a phone is really at the table needs location mode (plan phase 5b). Question 3 in section 9 offers one more layer that could come before it.

---

## 4. Data model and migrations

Migrations follow the expand-then-contract rule (CLAUDE.md, plan 14.9): the previous app version must keep working after each one. Numbers are given in the order the PRs are expected to merge; if PR 6 merges before PR 2, the two numbers swap.

### 4.1 Migration 039: write-off record (PR 2, expand)

```
ALTER TABLE orders ADD COLUMN written_off_amount numeric(12,2),     -- null on old rows until backfilled
                   ADD COLUMN write_off_note text CHECK (write_off_note IS NULL OR char_length(write_off_note) BETWEEN 3 AND 200),
                   ADD COLUMN write_off_dishes jsonb;                 -- {waiting, preparing, ready, served}
CREATE INDEX orders_written_off_idx ON orders (business_id, written_off_at DESC) WHERE payment_status = 'written_off';
```

Backfill, in the same migration:
- reasons `owner` and `new_party`: `written_off_amount = total` (those paths never zeroed the bill);
- reason `empty` with a `table_session_events` row of kind `table_reset` whose `detail->>'orderId'` is this bill: amount, note and dishes from that row's `detail`;
- every other `empty` bill: amount 0.

Safe for the previous version: three nullable columns and an index it never reads. Nothing changes the meaning of `write_off_reason`.

### 4.2 Migration 040: guest join times (PR 6, expand)

```
ALTER TABLE table_session_devices ADD COLUMN admitted_at timestamptz;   -- set only by the new code (3.7)
```

No backfill, on purpose (3.7, "Existing phones"). Safe for the previous version: a nullable column it never reads.

### 4.3 No migration in PR 3 and PR 4

PR 3 and PR 4 change only code. Both unique indexes stay, so nothing can create a second bill yet, but every read, lock, placement and answer is already written for several bills (section 6), and the sweep already closes settling sessions (there are none yet).

The SQL functions and triggers that pick "the table's bill" or list sessions by the three old statuses are replaced in migration 041, together with the index change. Until then there is only one bill and no settling session, so they are still correct.

### 4.4 Migration 041: several bills per table (PR 5)

1. `table_sessions.status` CHECK gains `'settling'`; `close_reason` CHECK unchanged (a settling session closes as `paid`, `unpaid_walkout`, `idle`, `owner_reset` or `table_replaced`).
2. The one-live-session index becomes two:
   - `table_sessions_one_starting_per_table` on `(table_id) WHERE status IN ('draft','awaiting_staff')`;
   - `table_sessions_one_ordering_per_table` on `(table_id) WHERE status = 'open'`.
   Settling sessions are not limited.
3. **Drop** `orders_one_pending_order_per_table_idx`. Add a plain index on `(table_id) WHERE payment_status = 'pending'` for the reads that used it.
4. `table_session_empty_since(s)` reads `s.order_id` instead of "the table's pending order" (`018:35-48`).
5. `orders_close_session_on_payment` (`018:84-98`): closes the sessions whose `order_id = NEW.id` (open or settling) as `paid`. A legacy open session with no `order_id` at the same table still closes as today.
6. A new trigger on `payment_status → 'written_off'` closes the sessions whose `order_id = NEW.id` as `unpaid_walkout` (names cleared by the existing close trigger).
7. `orders_move_session_with_table` (`018:105-129`): moves the sessions whose `order_id = OLD.id`, and **no longer closes** sessions at the target table (the target may have its own groups). The "both tables have an ordering group" refusal is checked in `switchOrderTable` before the update, and the new index makes a race fail safely.
8. **`restaurant_tables_close_session`** (`021_session_tab_link.sql:65-71`, the QR replace and archive trigger): closes `draft`, `awaiting_staff`, `open` **and `settling`** sessions as `table_replaced` (review P2). Unpaid bills are left as they are.
9. `table_session_expiry_reason`: a settling session is `idle` after `session_idle_minutes`; it is never `empty_timeout`.

Is this safe for the previous version (PR 3 and PR 4 code)? Yes: that code reads several bills, refuses any answer that does not name its bill (6.3), treats `settling` as "not ordering", and its sweep closes settling sessions. It is **not** safe for anything older, which is why PR 5 must ship in a later release than PR 3 and PR 4.

---

## 5. Release order and rollback (answers "decision 4")

The previous version must keep working after a new schema is live, because `deploy.sh` runs migrations first and a rollback restores the app, not the schema.

| Release | Ships | Can a table have two bills? | Rollback target | Why the rollback is safe |
|---|---|---|---|---|
| R1 | PR 1, PR 2 (039), PR 6 (040), PR 7 | No | today's app | 039 and 040 only add nullable columns; PR 7 has no migration |
| R2 | PR 3, PR 4 (no migration) | No (both indexes still there) | R1 | no schema change |
| R3 | PR 5 (041) | **Yes** | R2 | R2 finds every bill by its id, reads several bills per table, refuses any answer that does not name its bill without changing anything, treats `settling` as "not ordering" and closes settling sessions in its sweep |

So there is no on/off switch. R3 must not be released until R2 has been deployed. Releasing R2 and R3 on the same day is fine as long as they are separate deploys.

**Compatibility check** (plan 14.9, S42): R2's code runs against a database that R3 has written to. Reading is not enough (review P1), so the check also **acts**:
- a table with two unpaid bills receives an old-style "continue" and an old-style "write off" (no bill named): both are refused and **neither bill changes**;
- the same answers naming one of the bills change **only that bill**;
- a settling session whose phones never ask again is closed by R2's sweep after `session_idle_minutes`, its names cleared, its bill still unpaid;
- R2's dish, payment, move and reset actions on one bill leave the other bill and its group untouched.

---

## 6. Code changes

The inventory below lists every place that looks a bill up by its table, or lists sessions by status. "By bill" means: by `table_sessions.order_id` for a group's bill, by an explicit order id for staff actions, and by "every bill at this table" only where that is really meant.

### 6.1 Services and SQL (PR 3)

| Where | Today | Change |
|---|---|---|
| `lib/orders/service.ts:470-545` `placeAcceptedCustomerLines` | Appends to "the table's pending order" (`rows[0]`, no ORDER BY); a 23505 becomes `unpaid_tab` | Takes `orderId` (the bill) or `null` (create a new bill). Locks that bill only. No 23505 path |
| `lib/sessions/rounds.ts:309` `sendRound`, `:601-614` `decideLargeOrder` | Place by table | Place on `session.order_id` |
| `lib/sessions/rounds.ts:471-514` `listLargeOrderCards` | `LEFT JOIN orders ON table_id` duplicates a card per bill | Join on the session's `order_id` |
| `lib/sessions/rates.ts:15-25` `ratesFor` | Rates of "the table's pending order" | Rates of the group's bill, else the restaurant's |
| `lib/sessions/first-order.ts:189-242` `listFirstOrderCards` | Three scalar subqueries by table: **a second bill makes Postgres fail and the whole Requests board and the owner's bell return 500** | One lateral join listing the table's bills (id, since, total, whether a group is ordering by phone); each choice on the card carries its bill id |
| `first-order.ts:260-458` `decideFirstOrder` | Rates, continue and write-off by table | The answer contract of 6.3 |
| `lib/sessions/service.ts:225-289` `lockTableOrders`, `lockSessionOrderFirst` | Lock every pending bill at the table, then the session | Lock the session's own bill (plus, when a decision needs it, the other named bill), always in id order, then the sessions in id order. Lock order stays "bills, then sessions" |
| `service.ts:296-309` `writeOffEmptyTab(table)` | Writes off every empty bill at the table | `writeOffEmptyBill(orderId)`. Callers: expiry, reset, nobody-here, `writeOffTab` |
| `service.ts:314-333` `readTabAtStake(table)` | `max(total)`, `min(id)`, dishes summed over every bill | `readBillAtStake(orderId)` |
| `service.ts:1095-1111` `readStaffSessions` | One session per table; bill by table | Every ordering and settling session, each with its own bill and `since` (names: PR 6, owner read only) |
| `service.ts:1168-1231` `closeTableSession` (reset) | Cancels every line at the table, writes off every bill, unblocks every phone | Acts on the group's bill and session only; still revokes resume for that table's idle-closed sessions; unblocks phones at the table (as today) |
| `lib/orders/service.ts:555-585` `cancelTableLines` | Every bill at the table | `cancelBillLines(orderId)` |
| `lib/sessions/tab.ts:19-62` `writeOffTab` | Closes **every** open session at the table | Closes the bill's own session(s) only (the 041 trigger also does it) |
| `tab.ts:71-105` `nobodyAtTable` | Empty write-off by table | By the session's bill |
| `service.ts:1259-1264` `sweep` (review P2) | Selects `draft`, `awaiting_staff`, `open` | Also `settling`: the sweep is teardown, so it covers every live group |
| `service.ts:200-217` `liveSession`, `:591-600` `tableHasLiveSession`, `startDraft`, `requestJoin`; `resume.ts:131` | One live session, by the three statuses | These ask "is a group ordering here?", so they keep the three statuses and **exclude** `settling`. `startDraft` refuses only when a group is starting, or a group is ordering and is not all served (3.2) |
| `service.ts:93, 264, 275, 341, 351, 388, 853, 1068`, `stream.ts:17`, `table-order.ts:94` (`status <> 'closed'`) | "Not closed" means "live" | Classified one by one: reads and locks keep including `settling` (a settling group still has phones and a bill); `resolveMember` returns the status, and every endpoint that changes something refuses `settling` (3.3) |
| `lib/sessions/resume.ts:87-89,129-134,192,395` | Any live session at the table blocks or supersedes a resume | A resume is offered only when no group is ordering at the table (unchanged rule, read with the new statuses) |
| `lib/sessions/elsewhere.ts`, `table-order.ts` | Already by `s.order_id` | None |
| `lib/actions/order/actions.ts:203-275` `getTablesWithOrderStatus` | `active_order` = the first match | `active_orders: Order[]` (oldest first), with `since` |
| `actions.ts:445-456` `createOrder` | Refuses when the table has a bill; **with two bills `.maybeSingle()` errors, the error is ignored and it inserts** | Takes `newBill: boolean` (PR 5); without it, refuses as today, reading with `.limit(1)` so the check is correct with several bills |
| `actions.ts:625-722` `switchOrderTable` | Target must have no bill; same `.maybeSingle()` hole | The rule in 3.4 |
| `actions.ts:352-379` `getActiveOrderForTable` | Unused | Deleted |
| `lib/staff/attention.ts:67-81` | Fails with the board if `listFirstOrderCards` fails | Covered by the fix above |

### 6.2 Screens (PR 4 reads, PR 5 actions, PR 6 names)

| Where | Change |
|---|---|
| `lib/types/order.ts:40-49` `TableWithOrder` | `active_orders: Order[]` (keep `active_order` as the oldest, for one release) |
| `app/owner-dashboard/order/order-client.tsx` | Cards per bill; the realtime handlers (`handleOrderInsert` 241-284, `handleOrderUpdate` 286-587) update the bill by id instead of replacing "the table's order"; unread counts and notifications keyed by bill |
| `components/order/TableGridView.tsx`, `TableAccordionList.tsx` | One card per bill with "since 3:30 pm" when the table has two; "Add order" offered on a busy table (PR 5); "Write off" in the bill's menu for the owner (PR 2) |
| `components/order/AddOrderPanel.tsx`, `lib/client/order-draft.ts` | "Add to the 3:30 bill / Start a new bill"; the unsent draft is stored per table **and** bill |
| `components/order/SwitchTableDialog.tsx` | Targets include tables with bills (PR 5) |
| `components/requests/TableRequests.tsx`, `WriteOffDialog.tsx` | 3.3, 3.5 and 3.7; dialog title "Cancel Table 1 (since 3:30 pm) and write off its bill?" |
| `lib/orders/service.ts:1048-1139` `readStationQueue`, `readStationCancellations`, `readReadyLines` | Return `since` and `table_bills` (how many open bills the table has) |
| `lib/utils/station-queue.ts:57-58,104-130`, `components/station/StationScreen.tsx` | Label "T1 · 3:30" when `table_bills > 1`; the Bulk breakdown keyed by bill, not `table_number` |
| `components/customer-menu/TableGate.tsx`, `useSharedOrder.ts`, `OrderBar.tsx` | The "new group?" screen (3.2), the settling view (3.3), the decline message (3.5), the name-screen wording (3.7) |
| `app/owner-dashboard/transactions/page.tsx`, `components/order/TransactionsTable.tsx`, `lib/actions/payment/actions.ts`, `lib/utils/transactions-query.ts` | 3.6 |
| New `app/menu/[businessId]/page.tsx`; `app/t/[token]/client.tsx`, `useSharedOrder.ts`, `useTableSession.ts`; `readMemberView` (`lib/sessions/service.ts:954`) | 3.8 (PR 7): the `ended` view, the thank-you sheet, `location.replace`, the `sessionStorage` note, the view-only restaurant menu |

### 6.3 The owner's answer always names its bill (PR 3, review P1)

Today Accept carries `unpaidTab: "continue" | "write_off"` and no bill: "continue" appends to whichever unpaid bill comes first, and "write_off" writes off **every** unpaid bill at the table (`first-order.ts:401-433`). With two bills, neither can be told what the owner meant.

From PR 3 the answer is:

```
decision: "accept",
expectedTotal: number,
bill: { kind: "new" }                                   // PR 5 only (see below)
    | { kind: "continue", orderId: string }              // add to the named bill
    | { kind: "write_off_then_new", orderId: string }    // PR 3 and PR 4 only; removed from the card in PR 5
```

Rules, checked under the locks:
1. The named bill must be an unpaid bill of **this restaurant at this table**. Otherwise nothing changes and the owner reads "This table has changed. Look at it again."
2. A write-off touches **only the named bill** (`WHERE id = $orderId`), records its amount (3.6), and is never table-wide again, in this handler or anywhere else.
3. **An old-style answer** (`unpaidTab` with no bill, from a screen of an earlier build) is accepted **only when the table has exactly one unpaid bill**, and is then bound to that bill. With none or two or more, it is refused with nothing changed and the same words. The update banner then reloads the owner's screen.
4. **An answer of a kind this build does not know** (for example `{ kind: "new" }` arriving at R2 after a rollback from R3) is refused with nothing changed.
5. `closeTable` (reset) already sends `expectedOrderId`; from PR 3 it must equal the group's own bill (`session.order_id`), not "the table's smallest bill id".

---

## 7. Pull requests

Each PR goes to `development`, is reviewed and merged by the author, and is tested with the automated suites **and** browser simulations with the seed users (section 8). Days are working days for one developer.

| PR | Branch | Scope | Tests | Days |
|---|---|---|---|---|
| 1 | `fix/decline-confirm` | 3.5: confirmation dialogs on every Decline; a first-order Decline returns the group to draft without a block; the phone's message; P5 labels; `TableGate` wording | DB: decline → draft, list back and unlocked, no `blocked_until`, an old Send refused (version), a second and third decline behave the same; `undo_decline` answers "already answered". Unit: member view `lastFirstOrder`. Sim S6 | 1.5 to 2 |
| 2 | `feat/write-off-records` | Migration 039 + backfill; amount/note/dishes in every write-off; Write off on the Tables bill card; Transactions type filter, rows, totals, SQL union | DB: each path records the right amount before lines are cancelled; backfill from `table_reset` events; empty write-offs not listed; paging and totals with both kinds; another restaurant's write-offs never listed. Sims S8, S9 | 2.5 to 3 |
| 6 | `feat/guests-at-table` | Migration 040; 3.7: owner-only names, captain, join times on Requests; the name-screen wording | DB: `admitted_at` set on start, Allow (captain and owner), give_table and resume, never on a visitor; the owner read returns names and a waiter, kitchen or bar read never does (T24 test updated, not removed); names gone after close; a phone without `admitted_at` shows no name. Sim S11 | 1.5 to 2 |
| 3 | `refactor/bill-not-table` | 6.1 and 6.3 (services, SQL, actions, the answer contract, the sweep) with no other behaviour change | DB: every existing test passes; new tests build two unpaid bills **directly in SQL with the index dropped in the test database** and check each service touches only its own bill; the 6.3 rules including old-style and unknown answers; the sweep closes a settling row inserted in SQL | 3.5 to 4.5 |
| 4 | `feat/staff-per-bill-views` | 6.2 read side: Tables cards per bill, station labels, realtime handlers, types | Unit: `station-queue` labels and Bulk keys with two bills at one table; order-client reducers. Sim S5 on a test database with two bills | 1.5 to 2 |
| 5 | `feat/next-group` | Migration 041; 3.2 guest screens, 3.3 owner card and Seat the next group, Add order "Start a new bill", Switch table rule, settling view | DB: the 041 rules (pay one bill closes only its group; write-off closes only its group; move moves only its group; two starting groups refused; all-served check; QR replace and archive close an open and a settling group and leave both bills unpaid); the S42 compatibility check of section 5. Sims S1 to S4, S10, S12 | 3 to 4 |
| 7 | `feat/visit-ended` | 3.8: the `ended` member view, the thank-you sheet and redirect, the `sessionStorage` note, the view-only restaurant menu | DB: `ended` only for the phone that was in the session, only for the listed reasons, only for 12 hours; `idle`, `draft_ended`, `empty_timeout` and `declined` still answer as today; a stranger's cookie gets `none`. Unit: the tab note. Sim S13 | 1.5 to 2 |

Total: **14.5 to 19.5 days**.

---

## 8. Test plan

### 8.1 Database tests (`npm run test:db`)

Every new SQL rule gets a DB test (CLAUDE.md). In addition to the per-PR list above:
- **Lock order**: a payment of group 1's bill at the same moment as Accept of group 2 at the same table, and as a Send of group 1, never deadlock (`withTransaction` with `lockTimeoutMs`).
- **Privacy**: the "new group?" answer carries no dish or amount; staff reads other than the owner's board carry no name; nothing writes a name into `table_session_events.detail`, an order, a push or the outbox.
- **Expiry**: a settling session whose phones never ask again is closed by the sweep after `session_idle_minutes`, clears its names, and leaves its bill pending.
- **Sweep**: the expiry sweep writes off only the empty bill of the expiring session, never another group's.

### 8.2 Browser simulations (seed restaurant, local only)

Scripts like the one in Appendix A (Playwright, owner `owner@tohzawasho.test`, `waiter1`, `kitchen1`, phones at 390 × 844). Each reports PASS/FAIL with timings in the PR body.

| # | Flow | Expected |
|---|---|---|
| S1 | Group 1 orders, is served; group 2 scans | "Are you a new group?" → Start a new order → owner "Accept as a new bill" → two cards "since 3:30" and "since 4:30"; group 1's phones read "Your order is closed. Pay at the counter" |
| S2 | Group 1 still has a dish being prepared; group 2 scans | Only "Ask to join Pema" |
| S3 | Owner taps "Seat the next group" on group 1 with one dish still being made | The warning names the dish; group 1 settling; the dish stays on its bill and in the kitchen; the next phone that scans starts a new order with no join question |
| S4 | Group 1 pays while group 2 is ordering | Group 2's session, bill and kitchen tickets untouched; group 1's card and phones end |
| S5 | Kitchen with two bills at T1 | "T1 · 3:30" and "T1 · 4:30"; a Bulk group lists them separately; one bill shows plain "T1" |
| S6 | Owner declines a first order, twice | Dialog first; Keep it changes nothing; Decline → the phone's message, the list is back, Send works again; no blocked phone on Requests |
| S8 | Write off from Requests (group bill) and from Orders → Tables (waiter bill) | Both on Transactions with amount, reason and name of the staff member; payments total unchanged; the Type filter and search work |
| S9 | Transactions with a bank chosen | Write-offs hidden |
| S10 | Waiter "Start a new bill" on a busy table, then Switch table | A second card; a move into a table where both groups order by phone is refused in plain words |
| S11 | Three phones at a table; the owner on Requests; a waiter on Orders | The owner sees "Pema [Captain] · started the order 3:28 pm", "Karma · joined 3:31 pm", a waiting "Sonam"; the waiter's and kitchen's screens and every push and toast show no name; after payment the names are gone |
| S12 | Replace the QR of a table with an ordering and a settling group | Both groups closed, names gone, both bills still unpaid on Orders → Tables |
| S13 | A group pays while one phone is on the menu and another is in the background | The open phone shows "Your visit at Table 1 has ended" and moves to the restaurant's menu; Back does not return to the table; the background tab, reloaded, goes to the restaurant's menu too; a fresh scan of the same QR in a new tab starts a new order as usual; an idle-closed group is still offered to continue its tab |

---

## 9. Questions for the reviewers

Revision 1's questions were answered by the review and are now rules D8 to D11, D13 and D14 (section 2). New in revision 2, for PR 6:

1. Should **waiters** see the names as well (they are the ones at the tables), or the owner only? This plan says the owner only, because the Requests screen is owner-only today.
2. Is "joined" the time the guest was **let in** (this plan), or the time they **asked**? The time they asked is shown only while they are waiting.

For PR 7:

3. Should there be **one more layer against reopened links**? The QR code would carry a scan marker (`/t/<token>?scan=1`) that the page removes from the address bar at once. A link opened without it (from the browser's history, a bookmark or a shared message) would show the restaurant's menu with "To order, scan the QR code on your table." It stops casual reuse of a link, not a person who photographs the QR. **Every printed QR card would have to be printed again** before a restaurant turns phone ordering on (none has in production yet). This plan does not include it unless the reviewers ask for it.
4. Is **12 hours** the right time for a phone to be told "your visit has ended"? After that it is treated as a phone that never visited.

---

## 10. Out of scope, found along the way

- **The dashboard's peak-hours chart counts unpaid and written-off bills as revenue.** The `get_peak_hours` function (`db/local/008_main_performance.sql:5-26`, called at `lib/actions/analytics/actions.ts:440`) has no `payment_status` filter. A separate small fix (it is wrong today, with or without this plan).
- `orders.created_at` defaults to a timestamp without a zone (`001_schema.sql:186`). This plan avoids it; a later migration could fix the default.
- Location mode (plan phase 5b) is still not built; nothing here depends on it.

---

## Appendix A. The local simulation of 2026-12-01

Script: a Playwright run against the dev server with the seed restaurant (phone ordering on, undo 10 s, request expiry 5 min). Table P162; group 1's captain "Pema", group 2's "Karma"; dish Ema Datshi (Nu. 200, Nu. 230 with charges). The kitchen and the waiter were stood in for by setting the dishes to served in SQL (rows and JSON together).

```
07:43:20 setup: none | pending bills: 0
YES  owner sees group 1's first order card
YES  owner accepts -> open | pending bills: 1
07:43:49 group 1 served, bill: 230
YES  group 2 is told the table already has an order
YES  group 2's only way in is 'Ask to join Pema' (group 1's captain)
YES  there is NO 'start a new table' choice for group 2
YES  owner sees nothing for the first ~20 s
YES  owner card appears after 72 s
07:45:25 join card buttons: Allow / Give the table / Decline
07:45:25 tables-ordering card buttons: Nobody here? / Close / Cancel and write off unpaid bill
07:45:29 after Close: none | pending bills: 1
YES  owner sees group 2's first order
YES  the card says the table has an unpaid tab (group 1's)
07:45:44 first-order card buttons: Add to that tab · Nu. 230.00 / Write it off · Nu. 230.00 / Decline
YES  there is NO 'keep both bills' choice
YES  Decline is instant (no question) and shows an Undo toast
07:45:46 group 2 blocked now? 1
YES  Undo (tapped after 3455 ms) brings the card back
07:45:58 the Undo toast stayed 9.6 s; server undo window 10 s
07:46:15 blocked phones at the table: 1 | awaiting_staff | pending bills: 1
YES  the Transactions page shows no write-off at all
```

Two points were read from the code, not simulated: P4 (payment closing the other group's session) and P8's "amount only in the event log" for a reset.

## Appendix B. Decision log

| Date | Who | Decision |
|---|---|---|
| 2026-12-01 | Owner | D1 to D7 (section 2) |
| 2026-12-01 | Owner | D12: the owner sees the names, the captain and the join times of each table's guests. Supersedes, for the owner only, the rule of [customer-self-service-ordering.md](customer-self-service-ordering.md) that names are never shown to staff (revision 9, T24); deletion at close is unchanged |
| 2026-12-01 | Reviewer (dnamgyal00), adopted | D8, D9, D11, D13, D14; D10 changed from "three declines" to no limit |
| 2026-12-01 | Owner | D15: when a group's visit ends, its phones leave the table and see the restaurant's view-only menu |

## Appendix C. Review of revision 1 (dnamgyal00, changes requested)

| Point | Handled in revision 2 |
|---|---|
| **P1** A safe contract for old Accept answers before several bills exist: an old "write off" touched every bill at the table, an old "continue" picked any bill; an R2 rollback could not tell which bill an answer meant; compatibility must act, not only read | Section 6.3: every answer names its bill; old-style answers are bound only when the table has exactly one unpaid bill and are otherwise refused with nothing changed; unknown kinds refused; no write-off is ever table-wide. Section 5: the compatibility check sends both old answers to a table with two bills and expects no change |
| **P2** Settling sessions are not closed by the sweep (`service.ts:1260-1263`) or by the QR replace and archive trigger (`021:65-71`) | The sweep includes `settling` from PR 3 (6.1); migration 041 replaces `restaurant_tables_close_session` (4.4, item 8); every query that lists sessions by status is classified (6.1). Tests: a settling session that is never read again (8.1, section 5) and QR replace or archive with an open and a settling group (PR 5 tests, S12) |
| Section 9: keep automatic Nu. 0 write-offs out of Transactions | D8 |
| Section 9: keep "Nobody here?"'s explicit block | D9 |
| Section 9: hide "Add to the bill" while its group is ordering by phone | D11 |
| Section 9: use the first acceptance for "since" | D14 |
| Section 9: three declines is a retry limit, not an abuse limit | D10: the limit is dropped; abuse is limited by Accept and the existing per-table caps |
| Section 9: "Seat the next group" with dishes not served needs an explicit warning and must keep those dishes on the original bill | D13, 3.3, S3 |
