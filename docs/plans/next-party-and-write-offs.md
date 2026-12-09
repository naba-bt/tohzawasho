# Plan: seat the next group without waiting for the last one to pay, record write-offs, confirm declines, show who is at the table

Status: **built, revision 3. Every PR in section 7 is merged (PR 5 as 5a, #181, and 5b, #182); the S42 check of section 5 is recorded there. This document contains no code.**
Base: `development` at `81e988b` (all line references are to that commit).
Written 2026-12-01 from the owner's walk-through of a real restaurant evening and a local simulation of it (Appendix A).
Reviewer: dnamgyal00 (revisions 1 and 2, changes requested; Appendices C and D show how each point was handled).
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

| Area | Revision 1 | Revision 2 |
|---|---|---|
| Who is at the table | Staff see guest numbers only | **The owner sees names, the captain and join times** on Requests (3.7, new PR 6, migration 040) |
| Accepting over an unpaid bill (review P1) | The old "continue / write off" answer had no bill id, and the old write-off touched every unpaid bill at the table | **Every answer names the bill it is about.** An answer that does not, from an older screen, is accepted only when the table has exactly one unpaid bill, and otherwise refused with nothing changed. No write-off is ever table-wide (6.3) |
| Settling sessions left behind (review P2) | Only the expiry rule knew about `settling` | **The expiry sweep (PR 3) and the QR replace and archive trigger (migration 044) close settling sessions too**, and every query that lists live sessions is classified (6.1, 4.3) |
| Three declines | Called an abuse limit | **Dropped.** The group can start again straight away anyway; abuse is limited by the owner's Accept and the existing per-table caps (D10) |
| "Seat the next group" with dishes not served | Open question | **Allowed, with a warning that names the dishes; they stay on the group's bill** and the kitchen keeps making them (D13) |
| Section 9 questions | Open | **Answered** with the reviewer's recommendations (D8 to D11, D13, D14). The owner can still overrule any of them |
| A finished visit's browser tab | Not covered | **The tab leaves the table when the visit ends** and becomes the restaurant's view-only menu (3.8, new PR 7) |
| Migration numbers | 039, 040 | 039 write-offs, **040 guest join times**, **044 several bills** |
| Estimate | 11.5 to 15 days | **14.5 to 19.5 days** (PR 6, PR 7 and the review fixes) |

### What changed in revision 3

| Area | Revision 2 | Revision 3 (this file) |
|---|---|---|
| Which names the owner may see (review P2) | A name was shown when the phone had `admitted_at` | **A separate marker, `name_notice`, records that the guest typed the name on the screen that says the restaurant sees it.** It is set when the name is given, never later. `admitted_at` is only the join time (3.7, 4.2) |
| How a tab learns its visit ended (review P2) | The server said "ended" to the phone's cookie for 12 hours, so a fresh tab in the same browser was sent away too | **The tab names the visit it was in** (a visit id kept in the tab), and the server answers about that visit only. A fresh scan has no visit id and works normally, even in the same browser; the cookie decides nothing; no 12-hour window (3.8) |
| Section 9 questions | Open | **Answered** with the reviewer's recommendations (D16 to D18). None are left open |
| Estimate | 14.5 to 19.5 days | **15 to 20 days** (the marker and the visit id) |

## 0. Summary

| # | Change | PR | Database change |
|---|---|---|---|
| 1 | Decline asks "Are you sure?"; no phone is blocked; the group gets its list back and can send again | PR 1 | none |
| 2 | Write-offs keep their amount, reason and author, and are listed on the Transactions page; any bill can be written off from the Tables screen | PR 2 | 039 (expand) |
| 3 | Every service, query and trigger finds a group's bill by the bill, not by the table; every answer names its bill | PR 3 | none (code only) |
| 4 | The staff screens show one card, ticket and label per bill ("T1 · 3:30") | PR 4 | none (code only) |
| 5 | Two bills at one table: the new group's question ("New at Table 1?"), the owner's first-order card over a bill (D25, D26), "Seat the next group" and "Seat as a new group", the staff "Who is this order for?" | PR 5 | 044 (drops the one-bill rule) |
| 6 | The owner sees each table's guests by name, the captain and when each joined | PR 6 | 040 (expand) |
| 7 | When a visit ends, its phones' tabs become the restaurant's view-only menu, with no table | PR 7 | none |

Release order: **PR 1, PR 2, PR 6 and PR 7** can ship at any time. **PR 3 and PR 4** ship together and change no data. **PR 5** ships in a later release than PR 3 and PR 4. Because the code that can *read* several bills, and refuse any answer that does not name its bill, is live before any code can *create* a second bill, a rollback is always safe and no on/off switch is needed (section 5).

Estimate: about **15 to 20 working days** in total (section 7).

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
| D10 | **No limit on declines per group.** Revision 1 proposed closing the group's order on the third Decline; as the reviewer noted, the group could start a fresh order at once, so it limited nothing. Abuse stays limited by what exists today: every first order needs the owner's Accept, and a table allows at most 5 new orders and 5 join asks that were not let in per 10 minutes (D23; `service.ts:38-41`, `561-566`, `659-667`). |
| D11 | "Add to the 3:30 bill" is offered on the owner's card **only when that bill has no group ordering by phone** (a waiter took it, or its group's session has ended). A group that is still ordering by phone should be joined instead. |
| D13 | "Seat the next group" is allowed **while dishes are not served yet**, with a warning that names them. They **stay on the group's bill**; the kitchen keeps making them and the waiter serves them. |
| D14 | The **"since" time is when the owner accepted the group's first order** (`table_sessions.first_sent_at`), not when the draft started. |

Adopted on the reviewer's recommendation (revision 3). The owner can overrule any of them:

| # | Rule |
|---|---|
| D16 | Names are shown to the **owner only** in this work. Waiters, kitchen and bar keep guest numbers. |
| D17 | **"Joined" is the time the guest was let in** (`admitted_at`). The time they asked is shown only while they wait. |
| D18 | **No scan marker on the QR code in this work** (no reprint). A tab that recorded a visit leaves it when the visit ends (3.8); a fresh entry is treated as a new visitor, as today. |

Owner decisions of 2026-12-02, found while testing PR 6 (the table must not depend on one person who does not know they are special; 3.9):

| # | Decision |
|---|---|
| D19 | **Anyone at the table lets people in.** A join ask shows on every phone already at the table ("Karma wants to join · No · Allow"); the first tap wins. The owner is still asked after 60 seconds when nobody answers. |
| D20 | **Anyone at the table sends the first order.** It still goes to the owner for Accept. A table is never stuck because the person who started it has left. |
| D21 | **Removing goes by join order:** someone at the table may remove anyone who joined **after** them; the owner may remove anyone. A phone still waiting may be turned away by anyone at the table. The captain is not removed this way. |
| D22 | **Anyone at the table orders later rounds too** ("who can send" stays "anyone"; no screen offers the "only the captain" setting). So the owner needs no way to give the table to a guest already at it: that idea was built and dropped before release. |
| D23 | **The spam limit counts only asks that were not let in** (still waiting, told No, run out): at most 5 such asks per table in 10 minutes, and 3 waiting at once. Friends the table let in, and the first order, never count, so a group of any size gets in. When the limit is reached the phone says "This table has had a lot of requests just now. Please wait a few minutes and try again." Found while testing: a group of 6 was stuck for 10 minutes. |
| (dropped) | The captain role passing on by itself when the captain's phone goes quiet: judged confusing for guests and the owner. |

Owner decisions of 2026-12-03, from a click-through of every screen (both groups' phones, the owner, the waiter, the kitchen) in six scenarios. They make the screens of PR 4 and PR 5 simpler; sections 3.2 to 3.4 are updated to match:

| # | Decision |
|---|---|
| D24 | **The new group is asked one yes/no question**: "**New at Table 1?** The group before you has finished eating." with **Yes, start our own order** (primary) and **No, join Pema's table**. |
| D25 | **When the earlier bill belongs to a group that ordered by phone, the owner's first-order card is the normal one**: "Accept · Nu. 345.00" and Decline, plus one line: "A new bill. Pema's group (since 3:30 pm, Nu. 230.00) stops ordering and pays its own bill." There is no choice to make (D11), so there is no "Accept as a new bill" button to learn. |
| D26 | **When the earlier bill has no phones** (D11), the card asks about people, not bills: "This table already has a bill from 3:30 pm (Nu. 230.00), taken by a waiter. **Is this the same group?**" with **Same group: add to that bill** and **New group: separate bill**. The new order's total is in the card, not on the buttons. |
| D27 | **The owner's join card gains "Seat as a new group"**, next to Allow and Decline. It is for a group that has left the table (to pay at the counter) while the app still counts it as eating, usually because a dish was not tapped Served, so the next group could only ask to join. One confirmation names the dishes not served yet (D13); the earlier group becomes settling, and the phone that asked starts its own order as its captain ("You can start your own order"). Without it, the owner would have to decline, and the new group would read "The restaurant said no". |
| D28 | **The owner's table card has one main button, "Seat the next group"**; "Nobody here?" and "Cancel and write off" move into a "⋯" menu. The Requests section "Tables ordering" is renamed "**At the tables**" (a settling group is not ordering). |
| D29 | **Every bill shows its start time on every staff screen, whether the table has one bill or several**: "Table 1 · 3:30" on the Orders → Tables cards, Add order, the kitchen and bar tickets and Bulk groups. One rule everywhere (this replaces "the time only when a table has two bills" in 3.4). The time is the "since" time of 3.1. |
| D30 | **Add order on a table that has a bill asks "Who is this order for?"**: one button per bill ("The 3:30 group · Nu. 230.00") and **A new group: new bill**. Asked only when the table has a bill. |
| D31 | **A restaurant without waiters loses nothing**: everything on the Tables tab (payment, Add order and its question, Switch table) is the owner's as well. A settling group's phone that taps + reads "Your order is closed. **Please ask the staff** if you'd like anything else. They add it to your bill." (not "a waiter"). |
| D32 | **A group whose first order waits for the owner is only its "First order" card** (Accept or Decline). It appears under "Tables ordering" once accepted, so the owner never sees the same table twice with two sets of buttons. A first order that runs out goes back to the guests' list, so no waiting group is left without a card. The table card shows the group's bill ("Bill Nu. 230.00"). |
| D33 | **"Cancel and write off unpaid bill" becomes "Cancel order", and it only cancels what nobody has started.** A dish being made, ready or served stays on the bill and is charged, the same rule as Remove on the bill's card: once the kitchen has started, the guests pay for it. When nothing is left the table closes and the empty bill is cleared at Nu. 0 (never a loss); when something is left the table stays open so the bill can be paid. It never asks for a reason and never writes money off: not charging food that was made is **Write off this bill** on Orders → Tables, with a reason, and listed on Transactions. What was started is decided on the server under the locks, so a dish the kitchen starts a moment before the tap simply stays on the bill and the owner is told. The old Reset (`closeTable` with `reset`) stays on the server, unchanged, for a screen of the previous build; nothing on the new screen calls it. D28's "⋯ → Cancel and write off" is this Cancel order. **It does not do the old Reset's extra clean-up, on purpose** (review of #176): it does not let a blocked phone back in (the Blocked phones card has its own "Let it back in now"), and it does not cancel the resume requests of the table's earlier idle sessions (when everything is cancelled the bill is cleared, so there is nothing to resume; when started dishes stay, the bill is still legitimately resumable). If the empty bill cannot be cleared at that moment, the answer is "busy" and the group stays open, so the owner taps again (the dishes are already cancelled, so the next tap only closes it). |
| D34 | **"Close" becomes "Stop phone orders"** until PR 5 replaces it with Seat the next group (D3). Its dialog says that nothing is cancelled, that the bill stays to be paid, and when to use it (the guests are leaving, or a new group sits down). |
| D35 | **The "Nobody here?" block ends by itself after 24 hours, and the screens say so**; "Let it back in now" on Blocked phones lifts it sooner. |

The click-through is a private page of the owner's ("Next group at the same table"); its screens follow D24 to D31.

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
| An ordering group whose dishes are **all served** | "**New at Table 1?** The group before you has finished eating." Two buttons: **Yes, start our own order** (primary) and **No, join Pema's table** (D24) |

"All served" is decided on the server, from the older group's own bill, at the moment the phone asks:
- its bill has at least one served dish;
- no dish on it is waiting, being prepared, ready or held for the owner;
- the group has no request waiting (a first order, a large order);
- its shared list ("Our order") is empty.

The phone learns only "all served: yes or no" (no dishes, no amount); the captain's name is already shown on this screen today (decision of 2026-11-23).

"Yes, start our own order" starts a **draft** next to the older group. The older group keeps ordering if it wants to, until the owner accepts the new group's first order (3.3). The new group's first order always goes through the owner's Accept, so a wrong tap costs nothing.

### 3.3 The owner's Requests screen

**A first order from a table that already has a bill** (replaces the card in P3/P5). Two cases (D25, D26):

```
The earlier bill is a phone group's (the usual case, D25)
┌───────────────────────────────────────────────┐
│ Table 1                            First order │
│ From Karma's group (2 guests) · asked 1 min ago│
│ 1 × Ema Datshi                       Nu. 200.00│
│ A new bill. Pema's group (since 3:30 pm,       │
│ Nu. 230.00) stops ordering and pays its own.   │
│ [          Accept · Nu. 230.00              ] │
│                   Decline                      │
└───────────────────────────────────────────────┘

The earlier bill has no phones (a waiter took it, D11 and D26)
┌───────────────────────────────────────────────┐
│ Table 1                            First order │
│ From Karma's group (2 guests) · Nu. 230.00     │
│ 1 × Ema Datshi                       Nu. 200.00│
│ This table already has a bill from 3:30 pm     │
│ (Nu. 230.00), taken by a waiter.               │
│ Is this the same group?                        │
│ [     Same group: add to that bill          ] │
│ [     New group: separate bill              ] │
│                   Decline                      │
└───────────────────────────────────────────────┘
```

- **Accept** (D25) and **New group: separate bill** (D26): the new group's dishes go on a new bill. If the older group is still ordering, it becomes **settling** in the same transaction (its phones stop sending; its bill and any dishes still being made are untouched).
- **Same group: add to that bill**: the dishes go on the bill the card named (6.3).
- The new order's total is shown once, at the rates of the bill it goes on. The older bill's amount is in the sentence, never on a button (fixes P5).
- **"Write it off" leaves this card in PR 5**, when the D25 and D26 cards arrive. Until then it stays, bound to the bill it names (6.3). Writing off a bill is then done on that bill's own card (3.6), with a reason.

**The "At the tables" card** (the section was "Tables ordering", D28) shows the group's time, bill and guests (3.7), and loses Close. Its one main button is **Seat the next group**; **Nobody here?** and **Cancel and write off** are in a **⋯** menu (D28):

- **Seat the next group** opens a confirmation: "Table 1's group (since 3:30 pm) stops ordering from their phones. Their bill stays open; take payment at the counter as usual. The next group can scan and start a new order." When dishes are not served yet it adds, in bold: "**2 dishes are still being made for this group (1 × Ema Datshi, 1 × Suja). They stay on their bill.**" (D13). The session becomes settling.
- A settling group is shown under its table as "**Paying** · since 3:30 pm · Nu. 230.00" with its guests and only **⋯ → Cancel and write off this bill**. It disappears when the bill is paid or written off.
- **The join card gains Seat as a new group** (D27): Allow · **Seat as a new group** · Decline. Its confirmation: "Seat Sonam as a new group? Pema's group stops ordering from their phones and pays its own bill." plus the D13 sentence naming the dishes not served yet. The earlier group becomes settling and the asking phone becomes the captain of a new draft group, in one transaction (the same checks as "Seat the next group" and `startDraft`).
- Every write-off on this card acts on **that group's bill only**, never on another group's bill at the same table.

**What the older group's phones see when they are settling**: the bill and the dishes, read-only, with "Your order is closed. Pay at the counter when you're ready." A tap on + says "Your order is closed. Please ask the staff if you'd like anything else. They add it to your bill." The owner or a waiter adds it to their bill (3.4, D31). Every endpoint that changes something (the shared list, Send, join answers, removing a member) refuses a settling group with `reason: "settling"`; the reads keep working.

A settling session ends when its bill is paid or written off, when the table's QR is replaced or the table archived, or after `session_idle_minutes` (120 by default) even if its phones never ask again (the expiry sweep, 6.1). Its names are cleared then, as for every close.

### 3.4 The staff screens (Orders → Tables, Add order, kitchen and bar, receipts)

- **Orders → Tables**: one card **per bill**. A table with two bills shows two cards next to each other: "Table 1 · since 3:30 pm" and "Table 1 · since 4:30 pm". The occupied count stays "tables occupied" (a table with two bills counts once).
- **Add order on a table that has a bill** asks "**Who is this order for?**": one button per bill ("The 3:30 group · Nu. 230.00") and "**A new group: new bill**" (D30). Today it can only edit the one bill ("This table already has an active order. Use edit instead.").
- **Every label carries the bill's start time, on every staff screen, with one bill or several** (D29): "T1 · 3:30" on cards, tickets and Add order. A Bulk group lists the bills separately ("T1 · 3:30 ×1, T1 · 4:30 ×2") and never merges their notes.
- **No waiter needed** (D31): every action on the Tables tab is the owner's as well.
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

**Who sees names.** The **owner only**, on the **Requests** tab of the Orders page. That screen is already owner-only (`requireRole(OWNER_ONLY)` in `lib/actions/session/actions.ts:89-92`, read through `/api/staff/session-board`). Waiters, kitchen and bar keep seeing guest numbers at most (D16).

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
- A guest whose name may not be shown (see "Which names the owner sees" below) shows as "Guest 2", still with the captain badge and the join time when there is one.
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

**Which names the owner sees** (review of revision 2). A name is shown only if the guest typed it **on the screen with the new words**. Being let in later does not count. Two values are kept apart:

| Value | What it records | Set when | Used for |
|---|---|---|---|
| `name_notice` | Which words the guest saw when they gave the name: empty = the old words ("your friends see it"), `2` = the new words ("your friends and the restaurant") | **Once, when the name is given**: `startDraft`, `requestJoin`, or a resume request. Never changed afterwards | Whether the owner sees the name |
| `admitted_at` | When the phone was let in to the table | Becoming the captain (`startDraft`, an approved resume), being allowed (by the captain or the owner), being given the table (`give_table`) | "joined 3:31 pm", "captain since 3:52 pm" |

- The new name screen sends `nameNotice: 2` with the name; the server stores it only when it is present. A page loaded before the release sends no marker, even if the name arrives after the release, so that name is never shown.
- A resume request keeps its own `name_notice` next to its `nickname` (`table_access_requests`, `resume.ts:238`), and it is copied onto the phone together with the name when the resume is approved (`resume.ts:429`).
- The cases:

| Case | Name shown to the owner? | Join time shown? |
|---|---|---|
| Asked to join before the release, allowed after it | **No** ("Guest 4"): the name was given under the old words | Yes, from the Allow |
| A guest from before the release is given the table after it | **No** | "captain since …" yes |
| A new visitor waiting to join, after the release | **Yes**, under "Waiting to join" (no `admitted_at` needed) | No; "asked 2 min ago" from the request's `created_at` |
| Started or joined after the release | Yes | Yes |

**Data.** Migration 040 (expand): `table_session_devices.admitted_at timestamptz`, `table_session_devices.name_notice smallint` and `table_access_requests.name_notice smallint`, all nullable, no backfill. The close trigger still clears `nickname` (`017_table_sessions.sql:145`) and is not changed: `name_notice` on its own is not personal (it says which words were on the screen, not what was typed).

### 3.8 When a visit ends, the phones leave the table (PR 7)

**Why.** A table's link (`/t/<token>`) is printed on the table and never changes. After a group has paid, every phone in it still has that page open. Today the page simply stops treating the phone as a member, which looks the same as a phone that never ordered: opened again an hour later, at home, Add starts a new order for Table 1 (P11). Only the owner's Accept stands in the way. An open tab like that is a temptation, and sometimes just a mistake.

**What ends a visit.** The group's session closes because its visit is over:

| Close reason | Ends the visit? | Why |
|---|---|---|
| `paid` (the bill was paid) | **Yes** | The normal end |
| `unpaid_walkout` (the bill was written off) | **Yes** | The owner cleared the bill |
| `owner_reset` (Cancel and write off) | **Yes** | The owner ended the table |
| `owner_closed` (the owner's Close) | **Yes** | It signs every phone out of the table (added while building PR 7: the owner's Close is still there until PR 5) |
| `table_replaced` (QR replaced or table archived) | **Yes** | The old link no longer belongs to a table |
| `nobody_there` | **Yes** | Nobody was there |
| `idle` | **No** | The group may still be sitting there and can ask to continue the tab for 6 hours (resume, plan 7.4) |
| `draft_ended`, `empty_timeout` | **No** | Nothing was ever served; the group may well still be at the table |
| `declined` | **No** | A decline returns the group to its list (3.5) |

A settling group (3.3) is still at the table: its visit ends when its bill is paid or written off.

**What the phone does.**
1. The moment the phone learns its visit ended (the table's live stream, or the next poll when the phone wakes up), it shows a short sheet: "**Thank you for dining at Druk Cafe.** Your visit at Table 1 has ended." with one button, **See the menu**. A few seconds later it moves on by itself.
2. The page then **replaces itself** with the restaurant's menu, `/menu/<restaurant>` (`location.replace`, so the table's link is removed from this tab's history). Pressing Back, reopening the tab or restoring it after the browser was closed shows the restaurant's menu, not the table.
3. Phones often unload a background tab and reload it from its original address when it is opened again, so the tab must know **which visit it was in**. This is decided by the tab, not by the cookie: the table cookie (`tzs_table_<table>`) is shared by every tab in the browser and lasts 24 hours (`lib/sessions/http.ts:24`), so it cannot tell an old tab from a fresh scan (review of revision 2).

**Each tab records its own visit.**
- When a tab is let in to a table as the captain or a member, the member view gives it the visit's id (`visitId`, the session's id). The tab writes it to its own `sessionStorage`: "this tab was at Table 1 in visit X". Only one visit is recorded per tab.
- Every read the tab makes of the table (on load, after a live signal, on a poll) sends that id (`X-Visit-Id: X`).
- When the server answers that **visit X ended** (for a reason in the table above), the tab leaves at once (steps 1 and 2). It does this **whatever the cookie says now**, before it reads or changes anything else at the table, and it does not clear the cookie.
- When X closed for a reason that does **not** end the visit (idle, draft ended, declined), the tab behaves as today: it is offered to continue the tab, or starts or joins again, and then records the new visit.

**A fresh entry is a new visitor.** A tab with no recorded visit (a fresh scan of the QR, a new tab, a link opened from a message) is treated exactly as today, even in the same browser just after paying: the cookie's phone belongs to a closed visit, so the member view answers `none`, and the guest can start or join a new visit as usual.

**The same browser, two visits** (the case from the review). Pema pays at 4:10. At 4:20, still at the table, she scans the QR again in a new tab and starts visit Y; the cookie now belongs to Y. At 4:30 the old tab, still recording X, wakes up. It sends X, learns X ended, and goes to the restaurant's menu. Visit Y is not read, changed or interrupted; the new tab keeps ordering.

**The restaurant's menu** (`/menu/<restaurant>`, new; `/menu/*` is already a public route in `proxy.ts`):
- The same menu screen as a table, built from the same component the owner's preview already uses without a table (`app/menu-preview/page.tsx` renders `CustomerMenuClient` with no token).
- **No table**: no table number in the header, no Add to order, no shared list, no Call waiter, no join or name screens.
- Sold-out labels as on a table (a no-store read by restaurant instead of by table: `GET /api/r/<restaurant>/availability`, public like `/api/t/<token>/availability`; not under `/api/restaurant`, which `proxy.ts` keeps for owners).
- After a visit ended, a quiet line at the top, until it is closed: "Your visit at Table 1 has ended. To order again, scan the QR code on your table." (The leaving tab leaves this note in its own `sessionStorage`, so the page itself stays cached for everyone.)
- Cached like the table's page; the restaurant id in the address is the one the old `/menu/<restaurant>/<table>` links already use.

**What the server adds.** The member view (`readMemberView`, `service.ts:954`):
- adds `visitId` to the captain and member answers;
- takes the tab's recorded visit as an optional input. When it is given, the answer also carries `recordedVisit: { ended: true, restaurant, tableNumber }` if that visit belongs to the restaurant of the table in the address and closed for one of the reasons above. Otherwise the field is absent and the rest of the answer is as today.
- The cookie plays no part in this check. Knowing a visit id lets a tab learn only whether that visit ended, with the restaurant and table number it already knows, and the answer is the same for anyone who sends it.
- Closed sessions are kept (nothing deletes them), so **no time window is needed**: a tab reopened days later still leaves. Revision 2's 12-hour window is dropped.

**What this guarantees, and what it does not.**
- The guarantee covers **a tab that recorded the visit and still has its `sessionStorage`**. Browsers keep it when a tab is reloaded, or unloaded in the background and opened again, and usually when the browser restores its tabs after a restart.
- **Any other entry is a fresh entry.** That covers a tab closed and the link opened again from the history list, a bookmark or a message, a typed link, a photo of the QR code, or a browser whose site data was cleared. A fresh entry is a new visitor, exactly as today: the guest may start an order or ask to join, and a first order still needs the owner's Accept.
- Proving that a phone is really at the table needs location mode (plan phase 5b). A scan marker on the QR code is not part of this work (D18).

**From the review of PR 7 (#170).**
- `GET /api/r/<restaurant>/availability` takes any UUID, unlike the table's endpoint, which needs a real token. An id that is not a restaurant is answered 404 before the sold-out list is read. Only "this restaurant exists" is cached (for an hour), so a made-up id costs one small lookup and leaves nothing in the cache.
- `getPublicMenuData` checks the table first again, so a QR of a switched-off or deleted table fails without loading the menu. An unknown restaurant is still "Restaurant not found".
- Once a tab learns its visit ended, nothing more is sent from it: every call to the table refuses itself ("visit_ended"), including a tap just before the thank-you covers the screen and a change still waiting its turn. The server would refuse it anyway, since the session is closed.
- The owner's Close confirmation says that the guests' phones leave the table, and that to order again they scan the QR and the owner accepts again. That warns against an accidental Close.
- **Only a real "not found" is a 404.** The restaurant's menu page and a table's page call `notFound()` only for "Restaurant not found" or "Table not found or inactive" (`lib/menu/not-found.ts`). Any other failure, such as a database timeout, is thrown: Next then keeps the last good page and retries on the next request, instead of keeping a 404 for 15 minutes. The menu reads use `maybeSingle()`, so a database error is passed on as itself and never read as "not found".
- **A failed recorded-visit check does not fail the read.** The tab is answered as if it had recorded nothing, and the next read asks again.
- **The "visit ended" note carries the restaurant id.** It is shown only on that restaurant's menu.
- **Once the visit ended, only the thank-you is open.** The order sheet, dish sheet, category sheet, status bar and Call waiter are closed.
- **Table rows are never deleted.** "Delete" archives a table and Replace QR gives the same row a new token, so a tab on a replaced or archived table still learns its visit ended. If a row ever were deleted, its sessions would be deleted with it (ON DELETE CASCADE).
- Restaurant ids, visit ids and table ids from requests are checked with one shared `isUuid` (`lib/utils/uuid.ts`). The restaurant's menu page checks that the restaurant exists first, like the sold-out endpoint.
- **Not changed here:** `resolveTableToken` still turns a database error into "no such table", so a table's page can still cache a 404 after a database error while looking up the QR token. It is used in several places, so it is left for a follow-up.

---

### 3.9 The shared table (PR 8)

**Why.** The first person to order becomes the "captain" without knowing it, and today three things wait for them: letting friends in, the first order, and (where the restaurant chose it) later orders. People who leave early never hand over, and nobody knows such a flow exists. So the table, not one person, does these things (D19 to D22). Guests never see the word "captain"; phones still say "Pema started this order".

**The flow** (Pema scans first; Karma and Sonam are friends; Dorji is late; Tashi has a photo of the QR):

1. **Pema starts.** "You started the order for Table 1."
2. **Karma joins.** "Table 1 already has an order. Pema started it." Ask to join. Pema's phone: "Karma wants to join · No · Allow". Allow.
3. **Sonam joins.** Both Pema's and Karma's phones show the ask. Karma taps Allow; the bar leaves Pema's phone too. Two taps at once: the first wins, the second changes nothing.
4. **Anyone sends the first order.** Sonam taps Send order. Every phone: "Staff will confirm your table in a moment." The owner Accepts.
5. **Pema leaves.** Before the first order: Karma or Sonam sends it. After: nothing changes. Nobody does anything.
6. **Dorji arrives late.** Karma's and Sonam's phones show the ask; Sonam lets him in.
7. **Tashi, a stranger, asks.** Nobody knows him: someone taps No ("Karma said no"). If nobody answers, the owner is asked after 60 seconds (Allow · Give the table · Decline), as today.
8. **Phones in pockets.** Nobody sees the ask; the owner is asked after 60 seconds.
9. **Removing.** Pema (joined first) may remove Karma, Sonam and Dorji; Karma may remove Sonam and Dorji (Sonam too, though the owner let her in); Sonam may remove Dorji; Dorji nobody. The owner anyone. A phone removed and let in again counts as joining then. Each phone's Guests tab shows Remove only next to the people it may remove, and says "Anyone here can let new people in. You can remove people who joined after you."
10. **Later orders.** Anyone at the table sends them (D22), so nothing depends on Pema after she leaves.

**Found while testing, also in PR 8.**
- The join button says **"Ask to join Pema's table"**: the name tells a newcomer which group it is (a friend recognises it); it does not mean Pema decides.
- **No "Give the table" on the owner's join card** any more. It was for a squatter holding the table; the owner has Close and "Nobody here?" for a table where nobody really is. The server still accepts the answer for one release (an owner screen of the previous build may send it). **Reversed 2026-12-06 for a draft nobody has sent: see section 11 (D36 to D41).**
- **A removed guest's dishes keep their name.** A phone's retired record keeps its name until the table closes, and dishes from someone no longer at the table read "Sonam (left the table)", never "Guest 3", so nobody can say an anonymous guest ordered them. The owner's table card lists them under **Left the table** ("Sonam · Guest 3 · removed 3:30 pm"; a phone that asks again is under Waiting to join instead). Names are still deleted when the table closes, for privacy.
- After being removed, the button reads **"Ask to join Pema's table again"**.

**From the review of PR 8 (#169).**
- **Removing the member who sent the first order** while it waits for the owner withdraws it: the dishes go back to the list and the table is a draft again (`returnFirstOrderToDraft`), so the others can send it. Before D20 only the captain could send it and the captain cannot be removed; without this the table stayed "waiting for staff" for good.
- **A phone turned away while it was waiting** is recorded as `turned_away`, not `removed`: it never joined, so the owner's "Left the table" does not list it.
- **A removed guest who is let in again** gets a new record. When the same phone asks again, its sent dishes (`order_items.added_by_device_id`) move to the new record, as its unsent list rows already did. They are then shown under the person at the table now, not as a second "Sonam (left the table)", and that phone can still take back one that is not started. This follows the phone, never the name, so another guest with the same name is never given them. Only that column moves; the order's JSON, totals and stations do not use it.
- **The owner's card follows the same phone too.** When a phone asks again, an `asked_again` event links its new record to the one it replaces (no migration). A guest let back in shows the removal on their own row: "Sonam · Guest 3 · back 8:52 pm · removed 8:50 pm (was Guest 2)". They are not also listed under "Left the table". Another guest with the same name is a different phone, so it never hides the removed one from that list. A phone removed more than once is listed once, by its latest removal.
- **The owner's Accept, in the same moment the group withdraws its first order** (its sender was removed), says "The table changed this order before you answered." (`withdrawn`), not that the table closed.
- **A retired record keeps its name until the table closes**, for a removed member and for a visitor whose earlier ask ended: a deliberate privacy trade-off (the name goes at close, not at once). It is shown only to the people at the table and, under the new words, to the owner.
- **The bar shows what the waiting first order costs** ("Waiting for staff · Nu. 230"), not Nu. 0.

**What does not change.** Later orders follow the restaurant's setting (anyone, or only the captain). The captain keeps the moderation it had on the shared list (removing a friend's unsent dish, undoing another guest's round). Giving the table to a phone that is asking (the owner's join card, after 60 seconds) still removes the old captain: that is for a squatter.

**Server.** `decideJoinRequest` accepts an answer from any phone at the table (captain or member); "give_table" stays the owner's. `canSend` lets anyone at the table send while the table is a draft. `removeMember` compares join places (`admitted_at`, then guest number; a phone let in before migration 040 counts as the earliest). The member view gives every phone at the table the join asks, and `canRemove` per guest. No migration (it uses 040's `admitted_at`).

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

### 4.2 Migration 040: guest join times and the name notice (PR 6, expand)

```
ALTER TABLE table_session_devices ADD COLUMN admitted_at timestamptz,    -- when the phone was let in (3.7)
                                  ADD COLUMN name_notice smallint;       -- the words shown when the name was given; null = old words
ALTER TABLE table_access_requests ADD COLUMN name_notice smallint;       -- the same, for a resume request's name
```

No backfill, on purpose (3.7, "Which names the owner sees"). Safe for the previous version: nullable columns it never reads or writes. After a rollback to today's app the old screen (old words) inserts names with an empty `name_notice`, so they stay hidden when the new version returns.

### 4.3 No migration in PR 3 and PR 4

PR 3 and PR 4 change only code. Both unique indexes stay, so nothing can create a second bill yet, but every read, lock, placement and answer is already written for several bills (section 6), and the sweep already closes settling sessions (there are none yet).

The SQL functions and triggers that pick "the table's bill" or list sessions by the three old statuses are replaced in migration 044, together with the index change. Until then there is only one bill and no settling session, so they are still correct.

### 4.4 Migration 044: several bills per table (PR 5)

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
| R3 | PR 5 (044) | **Yes** | R2 | R2 finds every bill by its id, reads several bills per table, refuses any answer that does not name its bill without changing anything, treats `settling` as "not ordering" and closes settling sessions in its sweep |

So there is no on/off switch. R3 must not be released until R2 has been deployed. Releasing R2 and R3 on the same day is fine as long as they are separate deploys.

**Compatibility check** (plan 14.9, S42): R2's code runs against a database that R3 has written to. Reading is not enough (review P1), so the check also **acts**:
- a table with two unpaid bills receives an old-style "continue" and an old-style "write off" (no bill named): both are refused and **neither bill changes**;
- the same answers naming one of the bills change **only that bill**;
- a settling session whose phones never ask again is closed by R2's sweep after `session_idle_minutes`, its names cleared, its bill still unpaid;
- R2's dish, payment, move and reset actions on one bill leave the other bill and its group untouched.

### Result of the S42 check (2026-12-05)

R2's code was run against a database with migration 044 applied. The four checks above pass: nothing the R2 code does can lose or overwrite a bill or its group, so rolling the **code** back to R2 is safe. (The schema is not rolled back: R2 then runs on a 044 database, which is what was tested.) Three differences remain. None of them loses data:

| Difference on R2 + 044 | Why it is acceptable |
|---|---|
| The old **Reset** closes the group with reason `unpaid_walkout` instead of `owner_reset`, and returns `closed: false` | R2's screens do not call it. Only the recorded reason and the returned flag differ. |
| A draft waiting at a move's target table is no longer closed by the move | The draft is left as it was. Nothing is lost. |
| The database no longer refuses a second bill at one table (the one-bill index is gone), so R2's own "one bill per table" tests fail on 044 | They test a rule 044 removes on purpose. Run them against a database without 044. |

**What was deployed (confirmed on production).** One deploy, on 2026-12-04 (`5ce8a94`, the merge of #181, workflow run 47366372938), carried all three releases: migrations 039 and 040 (R1), PR 3 and PR 4 (R2) and PR 5a with migration 044 (R3). The production `schema_migrations` table lists 039 to 044 as applied at 2026-12-04 15:39:10 UTC, which matches the deploy log. Migrations 041 to 043 (peak hours, order line kind, billing schema) are not part of this plan; they went out in the same deploy. R1, R2 and R3 therefore did not go out as separate deploys, and no deploy of R2 alone ever ran live. The PR 5b screens (#182) merged after it and are not deployed yet.

If a rollback is needed, the code target is the deploy before it (`1dfc932`, 2026-12-01), which has none of PRs 1 to 8 or PR 5a, and which has **not** been through the S42 check against a database with 039 to 044. Check it before relying on it, or restore from the pre-deploy dump instead (`backups/pre-5ce8a944…-20261204-153906.sql.gz` on the server).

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
| `lib/sessions/tab.ts:19-62` `writeOffTab` | Closes **every** open session at the table | Closes the bill's own session(s) only (the 044 trigger also does it) |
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
| `lib/orders/service.ts:1048-1139` `readStationQueue`, `readStationCancellations`, `readReadyLines` | Return `bill_since` (the time of the bill's first dish, every station's dishes counted). `table_bills` is not needed: D29 puts the time on every label, so the label does not depend on how many bills the table has (PR 4) |
| `lib/utils/station-queue.ts:57-58,104-130`, `components/station/StationScreen.tsx` | Label "T1 · 3:30 pm" on every ticket (D29); the Bulk breakdown keyed by bill, not `table_number` (PR 4) |
| `components/customer-menu/TableGate.tsx`, `useSharedOrder.ts`, `OrderBar.tsx` | The "new group?" screen (3.2), the settling view (3.3), the decline message (3.5), the name-screen wording (3.7) |
| `app/owner-dashboard/transactions/page.tsx`, `components/order/TransactionsTable.tsx`, `lib/actions/payment/actions.ts`, `lib/utils/transactions-query.ts` | 3.6 |
| New `app/menu/[businessId]/page.tsx`; `app/t/[token]/client.tsx`, `useSharedOrder.ts`, `useTableSession.ts`; `readMemberView` (`lib/sessions/service.ts:954`) | 3.8 (PR 7): `visitId` and the `recordedVisit` answer, the tab's recorded visit in `sessionStorage` and the `X-Visit-Id` header on every table read, the thank-you sheet, `location.replace`, the view-only restaurant menu |
| `app/api/t/[token]/*` name-taking routes (start, join, resume), `lib/sessions/service.ts` `startDraft`, `requestJoin`, `decideJoinRequest`, `lib/sessions/resume.ts` | 3.7 (PR 6): accept and store `nameNotice`; set `admitted_at` on admission; a new owner-only board read that returns a name only when `name_notice = 2` |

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

**Done in PR 3a** (`refactor/bill-answers`):
- **`groupBill(session)`** is the one place that says which bill a group's dishes go on:
  - its own bill (`table_sessions.order_id`), while it is unpaid at this table;
  - for an ordering group from before bills were linked, the table's one unpaid bill, and `"unknown"` (nothing is placed) when there are several;
  - none (`null`) for a group whose first order is not accepted yet.
- Rounds and large orders are placed on that bill, and the group's link follows a new bill.
- **`placeAcceptedCustomerLines`** takes `billId` (or `null` for a new bill), and answers `bill_gone` when the named bill is no longer unpaid at the table.
- **`ratesFor(orderId)`** reads by bill. The large-order card reads the group's bill, one card per request.
- **The first-order card** lists `unpaid_bills` (id, since, total, what Accept costs on it), oldest first. `unpaid_tab_total` and `total_if_continued` are kept for one release and filled from the oldest bill.
- **Accept** takes `bill: { kind: "continue" | "write_off_then_new", orderId }`. The rules 1 to 4 above are enforced and answered `table_changed` ("This table has changed. Look at it again.") with nothing changed. The owner's card sends the bill.
- **One deliberate change.** A group's first order is quoted at the restaurant's rates, not at the rates of a waiter's bill already at the table. Until the owner answers, the group has no bill of its own. The owner's card still shows what Accept costs on that bill.

**Done in PR 3b** (`refactor/bill-locks`):
- **Locks.** `lockSessionOrderFirst` locks the group's own bill (`table_sessions.order_id`) and then the session. A group with no bill yet (a draft, a first order waiting, or an open group from before migration 021) still locks every unpaid bill at its table, because its first order may go on, or name, any of them. A change of the link while it waits is retried like a table move. The table-wide decisions (a new group, a join, a resume, Reset) keep locking the table's bills through `liveSession`.
- **One bill each:**
  - `writeOffEmptyBill(orderId)` and `readBillAtStake(orderId)` replace the table-wide `writeOffEmptyTab` and `readTabAtStake`;
  - `cancelBillLines(orderId)` replaces `cancelTableLines`;
  - Reset, the plain Close, "Nobody at this table?", the expiry sweep and the owner's Write off each act on the group's own bill (`billOfGroup`), and Reset is bound to that bill (rule 5);
  - Write off closes only the bill's own group;
  - resume brings only the old group's bill up to date.
- **Statuses.** `settling` is handled although this build never creates it:
  - the sweep closes it;
  - the owner's list and its people include it;
  - `liveSession` and the start screen leave it out;
  - `resolveMember` refuses every change from a settling phone and lets it read its list and send status;
  - join answers and Remove are refused;
  - `canSend` is false;
  - the member view shows it as open, without Send, until PR 5's own view.
- **The owner's list** (`readStaffSessions`) has one entry per group with its own bill and `since`.
- **Order actions:**
  - `getTablesWithOrderStatus` adds `active_orders` (oldest first), and `active_order` is the oldest;
  - `createOrder` and `switchOrderTable` read "has a bill" with `.limit(1)` and no longer ignore an error;
  - `getActiveOrderForTable` is deleted.
- **One deliberate change.** A Reset with no live group at the table no longer wipes the table's bill (before, it wiped every unpaid bill there). Once a paying group can stay at a table, that bill may be theirs. Such a bill is written off on its own card (Orders → Tables, Write off). It still takes resume back and lets blocked phones in. The owner's screen offers Reset only on a live group's card, so nothing on screen changes.
- **Left for PR 5**, as they need migration 044:
  - `startDraft` beside an ordering group (3.2);
  - Switch table into a table with a bill (3.4);
  - the settling screens.

**Done in PR 5a** (`feat/next-group`, the rules; PR 5b is the screens):
- **Migration 044** as in 4.4, with two deliberate choices:
  - the write-off trigger (item 6) does **not** act on an `empty` bill: the code that clears an empty bill (Cancel order, Nobody here, the sweep) closes the group with its own reason, and a trigger that closed it first would change that reason. The callers that write a non-empty bill off (Reset, the owner's Write off) close the group first, so their reason stays too; the trigger is a safety net for any other writer;
  - the unpaid bill of a group from before bills were linked (no `order_id`) is still "the table's bill" in `table_session_empty_since`, but only while it is the table's only unpaid bill.
- **A table has up to two live groups to meet**: one starting (draft or waiting for Accept) and one ordering (open), plus any number paying. `liveSessions` lists them starting group first; `liveSession` is what a newcomer meets (the starting group, else the ordering one). Locks are taken in that order (bills, then the starting group, then the ordering group).
- **`startDraft`** answers `session_exists` with `allServed` (yes or no, nothing else) when a group is ordering and nobody is starting. With `newGroup: true` (the phone answered Yes to "New at Table 1?") it starts a draft beside the group before it, but only if `groupAllServed` (3.2) holds at that moment; else the answer is the same `session_exists`. A group starting at the table is joined, never started beside. The draft route accepts `newGroup`.
- **Accept** (`decideFirstOrder`) takes `bill: { kind: "new" }`: the dishes go on a new bill, the bills already at the table stay, and **a group still ordering at the table becomes settling in the same transaction, before the new group opens**. `continue` over a bill a group holds by phone is refused (`table_changed`). `write_off_then_new` is kept for an owner screen of the previous build. The first-order card's `unpaid_bills` say which group (session id and status) holds each bill, so the card can tell D25 from D26.
- **`settleGroup`** (`lib/sessions/next-group.ts`) is the one place a group stops ordering: its status becomes `settling`, its waiting large order goes back to its list, and anyone asking to join is let go. Its bill and the dishes being made are untouched.
- **Seat the next group** is the owner action `seatNextGroup({ sessionId, expectedOrderId })`, bound to the bill the card showed. `readStaffSessions` returns `not_served` (the dishes still being made, in portions) for the D13 sentence.
- **Seat as a new group** is the owner's `answerJoin` decision `seat_new`: the group asked of settles, the phone that asked becomes the captain of a new draft at the same table, in one transaction. Only the owner may; refused when a group is already starting, or the group asked of is not ordering.
- **`closeTable`** takes the `sessionId` of the card the owner tapped. Without it, a table with two live groups changes nothing and says so.
- **Staff**: `createOrder` takes `new_bill` (D30, "A new group: new bill"); without it a table that has a bill refuses, now decided by the service under the table's lock (two staff at once: one wins). `switchOrderTable` lets a bill move into a table that has bills, and refuses, in plain words, only when the bill's own group is ordering and the target already has a group ordering (`billMoveBlocked`).
- **Tests**: `__tests__/next-group-db.test.ts` (35). Four older tests that built the second bill by dropping the one-bill index now rely on the migration, and three old-model tests were rewritten to the new rule (a draft at the target of a move stays; a staff order at the same moment as Accept is a second bill; a kind `new` is no longer unknown).

**Done in PR 5b** (`feat/next-group-screens`, the screens on top of 5a):
- **Guest**: after the name, a phone that meets a group that has finished eating is asked "New at Table X?" with **Yes, start our own order** and **No, join Pema's table** (D24; `allServed` from `session_exists`, the Gate `newGroup`). A group that is still eating gets today's "already has an order". A phone of a **paying** group (`paying` on the member view; `status` stays `open` for it) reads "Your order is closed. Pay at the counter when you're ready." and a tap on + says "Your order is closed. Please ask the staff if you'd like anything else. They add it to your bill." (D31).
- **Owner, first-order card**: the earlier bill is a phone group's (D25): "A new bill. Pema's group (since 3:30 pm, Nu. 230.00) stops ordering and pays its own bill." and one **Accept** (`bill: { kind: "new" }`); it is a waiter's (D26): "Is this the same group?" with **Same group: add to that bill** and **New group: separate bill**, the new order's total shown once. **Write it off, new bill** is gone from the card (the server keeps `write_off_then_new` for a screen of the previous build).
- **Owner, "At the tables"** (was "Tables ordering"): the card shows the group's time and bill; **Seat the next group** is its one main button (confirmation with the D13 sentence); **Nobody here?** and **Cancel order** are in a **⋯** menu; **Stop phone orders** is gone. A paying group shows "Paying · Nu. 230.00", no Remove, and only the ⋯ menu. The join card gains **Seat as a new group** (D27; the card now carries `session_id`).
- **Staff**: a bill's card on Orders → Tables offers **A new group: new bill** (D30). **Deviation:** instead of a "Who is this order for?" dialog, the choice is made by the button: every bill already has its own card whose **Edit** is "for this bill", so a question would only repeat it. **Switch table** lists every other table, empty ones first, marking those with a bill; the server refuses in plain words when both groups order by phone (5a).
- **Known limits** (review of #182): a table can hold two waiter bills (after "A new group: new bill"); the first-order card then offers "Same group: add to that bill" only for the oldest, and the owner cannot choose which. Rare; a bill picker is left for later. A paying group's phones are still treated like strangers in the waiter-call and "elsewhere" paths (as noted on #181).
- **A dialog opened from the "⋯" menu** (Nobody here?, Cancel order) uses a non-modal menu (`modal={false}`): with the default modal menu, closing the dialog left `pointer-events: none` on the body and froze the screen (found in the review of #182, checked in a browser simulation).
- **Tests**: unit tests for `notServedSentence` and for `newGroup` in `askForPlace`; browser simulations S1 to S4, D26, D27, S10 (PR body).

---

## 7. Pull requests

Each PR goes to `development`, is reviewed and merged by the author, and is tested with the automated suites **and** browser simulations with the seed users (section 8). Days are working days for one developer.

| PR | Branch | Scope | Tests | Days |
|---|---|---|---|---|
| 1 | `fix/decline-confirm` | 3.5: confirmation dialogs on every Decline; a first-order Decline returns the group to draft without a block; the phone's message; P5 labels; `TableGate` wording | DB: decline → draft, list back and unlocked, no `blocked_until`, an old Send refused (version), a second and third decline behave the same; `undo_decline` answers "already answered". Unit: member view `lastFirstOrder`. Sim S6 | 1.5 to 2 |
| 2 | `feat/write-off-records` | Migration 039 + backfill; amount/note/dishes in every write-off; Write off on the Tables bill card; Transactions type filter, rows, totals, SQL union | DB: each path records the right amount before lines are cancelled; backfill from `table_reset` events; empty write-offs not listed; paging and totals with both kinds; another restaurant's write-offs never listed. Sims S8, S9 | 2.5 to 3 |
| 6 | `feat/guests-at-table` | Migration 040; 3.7: owner-only names, captain, join times on Requests; the name-screen wording | DB: `admitted_at` set on start, Allow (captain and owner), give_table and resume, never on a visitor; `name_notice` set only when the name arrives with the marker, never by Allow or give_table; a join asked without the marker and allowed later shows no name but a join time; an old guest given the table shows no name; a new waiting visitor shows a name; a resume request's marker is copied with its name; the owner read returns names and a waiter, kitchen or bar read never does (T24 test updated, not removed); names gone after close. Sim S11 | 2 to 2.5 |
| 3 | `refactor/bill-answers` (3a), then 3b | Split in two for review (owner, 2026-12-02). **3a**: every answer and placement names its bill: `groupBill`, `placeAcceptedCustomerLines(billId)`, rounds and large orders on the group's own bill, `ratesFor` by bill, the first-order card's `unpaid_bills` and the 6.3 answer contract (with the owner's card sending the bill). **3b**: the locks, write-offs, reset (6.3 rule 5), the sweep, the status classification, resume, the staff session list and the order actions. Both ship in R2. Was: 6.1 and 6.3 (services, SQL, actions, the answer contract, the sweep) with no other behaviour change | DB: every existing test passes; new tests build two unpaid bills **directly in SQL with the index dropped in the test database** and check each service touches only its own bill; the 6.3 rules including old-style and unknown answers; the sweep closes a settling row inserted in SQL | 3.5 to 4.5 |
| 4 | `feat/staff-per-bill-views` | 6.2 read side: Tables cards per bill, station labels, realtime handlers, types | Unit: `station-queue` labels and Bulk keys with two bills at one table; order-client reducers. Sim S5 on a test database with two bills | 1.5 to 2 |
| 5 | `feat/next-group` | Migration 044; 3.2 guest screens, 3.3 owner card and Seat the next group, Add order "Start a new bill", Switch table rule, settling view | DB: the 044 rules (pay one bill closes only its group; write-off closes only its group; move moves only its group; two starting groups refused; all-served check; QR replace and archive close an open and a settling group and leave both bills unpaid); the S42 compatibility check of section 5. Sims S1 to S4, S10, S12 | 3 to 4 |
| 8 | `feat/shared-table` (after PR 6) | 3.9: anyone at the table lets people in and sends the first order; removing by join order; and the empty write-off message from the review of #167 | DB: a member answers a join, a waiting phone cannot, only the owner gives the table; a member sends the first order; `canRemove` and the server agree for four guests in join order, whoever let them in; a group of eight all get in (D23) while asks that are turned down still hit the limit; a phone without a join time counts as earliest; anyone turns away a waiting phone; `writeOffEmptyTab` reports what it cleared. Unit: send rules, the owner's lines. Sim S15 | 1 |
| 7 | `feat/visit-ended` | 3.8: `visitId`, the recorded-visit answer, the tab's recorded visit, the thank-you sheet and redirect, the view-only restaurant menu | DB: `recordedVisit.ended` only for the listed reasons and only for a visit of the same restaurant; `idle`, `draft_ended`, `empty_timeout` and `declined` give no `ended`; the answer does not change with the cookie (no cookie, the old phone's cookie, a cookie now in a new visit); no request without a visit id ever gets `ended`. Unit: the tab records a visit only as captain or member, leaves on `ended` before any other call, and follows a new visit after a non-ending close. Sims S13, S14 | 1.5 to 2 |

Total: **15 to 20 days**.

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
| S1 | Group 1 orders, is served; group 2 scans | "New at Table P1?" → Yes, start our own order → owner Accept (D25) → two cards "T1 · 3:30" and "T1 · 4:30"; group 1's phones read "Your order is closed. Pay at the counter" |
| S2 | Group 1 still has a dish being prepared; group 2 scans | Only "Ask to join Pema" |
| S3 | Owner taps "Seat the next group" on group 1 with one dish still being made | The warning names the dish; group 1 settling; the dish stays on its bill and in the kitchen; the next phone that scans starts a new order with no join question |
| S4 | Group 1 pays while group 2 is ordering | Group 2's session, bill and kitchen tickets untouched; group 1's card and phones end |
| S5 | Kitchen with two bills at T1 | "T1 · 3:30 pm" and "T1 · 4:30 pm"; a Bulk group lists them separately; one bill shows "T1 · 3:30 pm" too (D29) |
| S6 | Owner declines a first order, twice | Dialog first; Keep it changes nothing; Decline → the phone's message, the list is back, Send works again; no blocked phone on Requests |
| S8 | Write off from Requests (group bill) and from Orders → Tables (waiter bill) | Both on Transactions with amount, reason and name of the staff member; payments total unchanged; the Type filter and search work |
| S9 | Transactions with a bank chosen | Write-offs hidden |
| S10 | Waiter "Start a new bill" on a busy table, then Switch table | A second card; a move into a table where both groups order by phone is refused in plain words |
| S11 | Three phones at a table; the owner on Requests; a waiter on Orders | The owner sees "Pema [Captain] · started the order 3:28 pm", "Karma · joined 3:31 pm", a waiting "Sonam"; the waiter's and kitchen's screens and every push and toast show no name; after payment the names are gone. A join asked from a page loaded before the release (no marker) and allowed after it shows "Guest 4 · joined …" with no name |
| S12 | Replace the QR of a table with an ordering and a settling group | Both groups closed, names gone, both bills still unpaid on Orders → Tables |
| S13 | A group pays while one phone is on the menu and another is in the background | The open phone shows "Your visit at Table 1 has ended" and moves to the restaurant's menu; Back does not return to the table; the background tab, reloaded, goes to the restaurant's menu too; an idle-closed group is still offered to continue its tab |
| S15 | The shared table (3.9): Pema, Karma, Sonam at one table, the owner on Requests | Sonam's ask shows on Pema's and Karma's phones and Karma lets her in; Sonam sends the first order; each phone's Guests tab shows Remove only for people who joined after it, and Karma removes Sonam; the owner's join card says "Nobody at the table has answered" |
| S14 | Same browser, two visits (review of revision 2): a phone pays; the same browser opens the QR in a fresh tab and starts a new order; then the old tab is woken | The fresh tab is not sent away and its first order reaches the owner; the old tab leaves for the restaurant's menu; the new visit's session, list and device are unchanged afterwards (checked in SQL) and the new tab keeps ordering |

---

## 9. Questions for the reviewers

None are open. Revision 1's questions became D8 to D11, D13 and D14; revision 2's became D16 to D18 (section 2):

| Revision 2 question | Answer |
|---|---|
| Should waiters see names? | No, the owner only (D16) |
| Is "joined" the time let in or the time asked? | Let in (D17) |
| A scan marker on the QR code (reprint)? | Not in this work (D18) |
| Is 12 hours the right window for "your visit has ended"? | No window is needed any more: the tab names its own visit, and closed visits are kept (3.8) |

---

## 10. Out of scope, found along the way

- **The dashboard's peak-hours chart counts unpaid and written-off bills as revenue.** The `get_peak_hours` function (`db/local/008_main_performance.sql:5-26`, called at `lib/actions/analytics/actions.ts:440`) has no `payment_status` filter. A separate small fix (it is wrong today, with or without this plan).
- `orders.created_at` defaults to a timestamp without a zone (`001_schema.sql:186`). This plan avoids it; a later migration could fix the default.
- Location mode (plan phase 5b) is still not built; nothing here depends on it.
- **The kitchen's and bar's "cancelled by the owner" notices need a proper design** (owner, 2026-12-03, from testing). Today each cancelled table is a full-width red banner with its own **Got it** (`components/station/StationScreen.tsx:355-377`), stacked above the queues, so a busy evening pushes the New, Preparing and Ready columns off the screen. A dismissed notice is only remembered in that browser tab, so a reload brings them all back. Each one also says "Stop making" even when nothing was started. To decide in its own PR:
  - only dishes that were **being made** call for "Stop making"; a dish nobody started simply leaves the New column, with at most a quiet line;
  - one compact "Cancelled" panel listing the tables, one **Got it** for all, rather than one banner each;
  - a dismissal that survives a reload.
  - **Done** (`feat/kitchen-cancelled-banner`, PR #186, merged 2026-12-05): `components/station/CancelledPanel.tsx` is one compact panel with one **Got it**. Only a dish that was being made (or ready) is listed under **Stop making** (red, with the alarm sound); a dish nobody started is a quiet line ("Also taken off the screen (not started)"), and a panel with nothing to stop is grey and silent. A dismissal is kept in the browser's local storage per restaurant and station (`lib/client/station-notices.ts`) and forgotten after 30 minutes, so a reload does not bring the notices back. **Also** (found while testing): the owner's **Write off this bill** cancels no line (it keeps the dishes and only ends the bill, which hides it from the stations), so the cook lost the card with no notice, even with a dish on the stove. `readStationCancellations` now also lists the unfinished dishes (waiting, being made, ready) of a bill written off as `owner` or `new_party` in the last 15 minutes, by their status (`started` for being made or ready); an empty bill and a paid bill have nothing to tell.

---

## 11. Giving the table, for a draft that was left behind (2026-12-06)

**The case.** Walker scans the table, adds dishes and never sends them, then leaves. Tashi scans the same table: the table "already has an order", and nobody is there to let him in. Until now Tashi saw "ask to join Walker's table", the owner heard of it after 60 seconds, had no way to hand the table over, and could not even see a draft (the tables list shows only orders that were sent). Every ask also restarted the draft's idle time, so a dead draft could live for the full hour.

| # | Decision | Why |
|---|---|---|
| D36 | **"Give the table" is back on the owner's join card, for a draft only.** The server refuses it for a group waiting for the owner, ordering or paying (`not_allowed`, the ask stays open). For a group that has sent its order, "Seat as a new group" is the answer. | Nothing was sent, so handing a draft over costs nobody an order. A group that has sent has people and dishes at stake. |
| D37 | **Giving the table starts again for the new captain.** The phone becomes captain; everyone who was at the table (the captain and any friends they let in) is taken off, **and the list nobody sent is cleared**. Other phones still waiting to be let in stay waiting and now ask the new captain. | Dishes the new captain never chose must not be sent as theirs, and a friend of the old captain must not keep adding to the list. |
| D38 | **Those taken off may ask again** (they are visitors, not shut out of the session) and are told "The table was given to someone else". This replaces the earlier rule that shut the old captain out for good. | Nothing was sent, so a mistake costs nothing; the new captain or the owner answers if they come back. |
| D39 | **An ask to join does not count as a draft's activity.** The idle time of a draft runs from the last dish added, changed or removed, or the last answer by someone at the table (or the owner letting someone in or giving the table). The owner's No does not count. A group that is ordering still counts an ask. | Otherwise a left-behind draft is kept alive by the very people it blocks (up to the hour cap). |
| D40 | **A draft quiet for 5 minutes (`STALE_DRAFT_MINUTES`) is "left behind".** The scanning phone is asked "Walker started a list here, but nobody has touched it for N minutes and nothing was sent. Are you with them?" with **I'm with Walker** (the ordinary ask) and **I'm new here**. A fresh draft keeps the ordinary screen. The phone is told only the minutes, never the dishes. | The one question the owner cannot answer from the counter is whether this phone belongs to the group. |
| D41 | **"I'm new here" reaches the owner at once** (migration 063, `table_access_requests.new_here`, set by the server only for a draft that really is quiet). The card says so, shows how long the list was left and how many dishes (never their names), and offers Allow, Give the table, Decline. The table's phones see "says they are new here" and may say No first. An ordinary ask still waits 60 seconds. | With nobody at the table there is nobody to answer for 60 seconds; a friend of the group still gets the table's chance first. |

**Found while building.** `resolveMember` read a phone's role before waiting for the session lock, so a phone taken off the table at that moment (removed, or the table given away) could still add one dish. It now reads the role again after the lock. This also closes the same gap for an ordinary removal.

**Not changed.** The automatic hand-over when a captain goes quiet stays dropped (D22 note); a draft still ends by itself after `draft_idle_minutes` (30) of quiet or `draft_max_minutes` (60) from opening; the owner still cannot see a draft on the tables list; "Seat the next group" and "New at Table X?" are untouched.

**Checked.** `__tests__/give-table-draft-db.test.ts` (29 situations, real Postgres): left-behind detection, an ask not restarting the clock, "new here" honoured only for a quiet draft, the owner card at once, the full reset with several people, asking again, the refusals for every other status, two taps at once, a dish added at the same moment as the hand-over, a second table untouched. Two phones in the browser: the new question, the instant owner card, the confirmation, and the new captain's empty list.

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
| 2026-12-01 | Reviewer (dnamgyal00), adopted | D16, D17, D18; the 12-hour "visit ended" window replaced by the tab's recorded visit |
| 2026-12-02 | Owner | D19 to D23, the shared table (3.9), found while testing PR 6; the automatic hand-over of the captain and the owner's "Give the table" next to a guest were considered and dropped |
| 2026-12-03 | Owner | D24 to D31, from the walk-through of the next-group screens |
| 2026-12-03 | Owner | D32 to D35, from testing PR 3b: a waiting group shown twice, "Close" read as "cancel", an unstarted order written off as a loss |
| 2026-12-06 | Owner | D36 to D41, from simulating the walked-away draft (section 11): "Give the table" is back for a draft only; removed guests may ask again; an ask no longer keeps a draft alive; "I'm new here" |

## Appendix C. Review of revision 1 (dnamgyal00, changes requested)

| Point | Handled in revision 2 |
|---|---|
| **P1** A safe contract for old Accept answers before several bills exist: an old "write off" touched every bill at the table, an old "continue" picked any bill; an R2 rollback could not tell which bill an answer meant; compatibility must act, not only read | Section 6.3: every answer names its bill; old-style answers are bound only when the table has exactly one unpaid bill and are otherwise refused with nothing changed; unknown kinds refused; no write-off is ever table-wide. Section 5: the compatibility check sends both old answers to a table with two bills and expects no change |
| **P2** Settling sessions are not closed by the sweep (`service.ts:1260-1263`) or by the QR replace and archive trigger (`021:65-71`) | The sweep includes `settling` from PR 3 (6.1); migration 044 replaces `restaurant_tables_close_session` (4.4, item 8); every query that lists sessions by status is classified (6.1). Tests: a settling session that is never read again (8.1, section 5) and QR replace or archive with an open and a settling group (PR 5 tests, S12) |
| Section 9: keep automatic Nu. 0 write-offs out of Transactions | D8 |
| Section 9: keep "Nobody here?"'s explicit block | D9 |
| Section 9: hide "Add to the bill" while its group is ordering by phone | D11 |
| Section 9: use the first acceptance for "since" | D14 |
| Section 9: three declines is a retry limit, not an abuse limit | D10: the limit is dropped; abuse is limited by Accept and the existing per-table caps |
| Section 9: "Seat the next group" with dishes not served needs an explicit warning and must keep those dishes on the original bill | D13, 3.3, S3 |

## Appendix D. Review of revision 2 (dnamgyal00, changes requested)

| Point | Handled in revision 3 |
|---|---|
| **P2** `admitted_at` does not show that a guest gave the name under the new words: a join asked before the release and allowed after it, or an old guest given the table, would expose a name collected under the old promise; a new visitor waiting has no `admitted_at`, so the named "Waiting to join" could not work | 3.7 and 4.2: a separate `name_notice`, set once when the name is given and only when the new screen sends the marker (also on resume requests, copied on approval). `admitted_at` is only the join time. Tests in PR 6 and S11: a join asked before the release and allowed after it, an old guest given the table, a new waiting visitor |
| **P2** The `ended` answer was keyed by the cookie, which all tabs share and which lasts 24 hours: a fresh scan in the same browser would be sent away, and the answer had no visit id to compare with the tab's note | 3.8: each tab records its visit id and sends it; the server answers about that visit only, never by cookie; a tab with no recorded visit is a new visitor as today. Tests in PR 7 and the new S14: pay, start a new visit in a fresh tab of the same browser, wake the old tab; the old tab leaves and the new visit is untouched |
| Section 9: names owner-only; "joined" = admission time; no QR reprint for a scan marker | D16, D17, D18 |
| Section 9: a 12-hour window lets a tab reopened later act as a new visitor; narrow the guarantee | The window is gone (the tab names its visit and closed visits are kept). The guarantee is stated for tabs that keep their `sessionStorage`; every other entry is a fresh entry (3.8, "What this guarantees, and what it does not") |
