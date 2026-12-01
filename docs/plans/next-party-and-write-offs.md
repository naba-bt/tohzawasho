# Plan: seat the next group without waiting for the last one to pay, record write-offs, confirm declines

Status: **proposal for review, revision 1. This document contains no code.**
Base: `development` at `81e988b` (all line references are to that commit).
Written 2026-12-01 from the owner's walk-through of a real restaurant evening and a local simulation of it (Appendix A).
Related plan: [customer-self-service-ordering.md](customer-self-service-ordering.md) (sections 7.2 to 7.5 are the ones this plan changes).

> **Owner decisions of 2026-12-01** (section 2 has the full list):
> 1. A table is no longer held by one bill. **Each group of guests gets its own bill**, shown by table and the time the group started ("Table 1 · since 3:30 pm"). The next group can sit down and order while the last one is still paying at the counter.
> 2. A new group that scans the QR is offered **"Start a new order"** only when **everything the group before it ordered has been served**. While that group is still eating, the only way in is **"Ask to join Pema"**, as today.
> 3. **"Close" is removed** from the owner's table card. **"Seat the next group"** takes its place.
> 4. **Write-offs are recorded in Transactions**, with the amount, the reason and who did it.
> 5. **Declining asks for confirmation** first. The Undo toast is removed.
> 6. **A decline never blocks a phone.** The group gets its list back and can send it again themselves; they do not have to go to the counter.

## 0. Summary

| # | Change | PR | Database change |
|---|---|---|---|
| 1 | Decline asks "Are you sure?"; no phone is blocked; the group gets its list back and can send again | PR 1 | none |
| 2 | Write-offs keep their amount, reason and author, and are listed on the Transactions page; any bill can be written off from the Tables screen | PR 2 | 039 (expand) |
| 3 | Every service, query and trigger finds a group's bill by the bill, not by the table | PR 3 | none (code only) |
| 4 | The staff screens show one card, ticket and label per bill ("T1 · 3:30") | PR 4 | none (code only) |
| 5 | Two bills at one table: the new group's start screen, the owner's "Accept as a new bill", "Seat the next group", the staff "Start a new bill" | PR 5 | 040 (drops the one-bill rule) |

Release order: **PR 1 and PR 2** can ship at any time. **PR 3 and PR 4** ship together and change no data. **PR 5** ships after them. Because the code that can *read* several bills is live before any code can *create* them, a rollback is always safe and no on/off switch is needed (section 5).

Estimate: about **11 to 15 working days** in total (section 7).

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

Defaults proposed in this plan, **for the reviewers to confirm** (section 9):

| # | Default |
|---|---|
| D8 | Bills written off automatically at Nu. 0 (an empty bill cleared by the system) are **not listed** on Transactions. |
| D9 | "Nobody here?" **keeps** its 24-hour block: it is for a table where nobody is sitting, not for a mistake, and the owner can lift it ("Let it back in"). |
| D10 | A table's first order can be declined **three times**; the third Decline ends the group's order (still without a block), so a prank cannot keep the owner busy. |
| D11 | "Add to the 3:30 bill" stays on the owner's card only when that bill has **no group ordering by phone** (a waiter took it, or its group's session has ended). A group that is still ordering by phone should be joined instead. |

---

## 3. Design

### 3.1 Words used in this plan

- **Group**: the people who sat down together. In the database, one `table_sessions` row (draft → awaiting_staff → open → closed) and the phones in it.
- **Bill**: one `orders` row with `payment_status = 'pending'`. A group's bill is `table_sessions.order_id` (added in migration 021, set when the first order is accepted).
- **Settling**: a new session status. The group has finished ordering and is paying. Its bill stays open; its phones can see the bill and the dishes but cannot send.
- **"Since" time**: when the group's first order was accepted (`table_sessions.first_sent_at`). For a bill a waiter took without phones, the time of its first dish (`min(order_items.placed_at)`). `orders.created_at` is **not** used: its default is a timestamp without a zone (`001_schema.sql:186`; see the note in `028_practice_table.sql:84`).

### 3.2 A new group arrives at a table (guest phone)

The group's phone scans the QR and taps Add on a dish. It is asked for a name as today. Then:

| What is at the table | What the new phone sees |
|---|---|
| Nobody, or only bills with no group ordering by phone | It starts its own order, as today ("Your name for this table" → Continue) |
| A group whose dishes are **not all served**, or who still has dishes in Our order, or who is waiting for the owner | Today's screen: "Table 1 already has an order. Pema started this order." → **Ask to join Pema** (D2) |
| A group whose dishes are **all served** | "**Table 1: are you a new group?** The people here before you have finished eating." Two buttons: **Start a new order** (primary) and **Join Pema's table** (secondary) |

"All served" is decided on the server, from the older group's own bill, at the moment the phone asks:
- its bill has at least one served dish;
- no dish on it is waiting, being prepared, ready or held for the owner;
- the group has no request waiting (a first order, a large order);
- its shared list ("Our order") is empty.

The phone learns only "all served: yes or no" (no names, no dishes), which keeps the privacy rule of plan 7.3 and T24.

"Start a new order" starts a **draft** next to the older group. The older group keeps ordering if it wants to, until the owner accepts the new group's first order (3.3). The new group's first order always goes through the owner's Accept, so a wrong tap costs nothing.

### 3.3 The owner's Requests screen

**A first order from a table that already has a bill** (replaces the card in P3/P5):

> **Table 1 · New group** · First order
> 1 × Ema Datshi · Nu. 200.00
> *The group here since 3:30 pm has an unpaid bill of Nu. 230.00. It stays open until they pay.*
> [ **Accept as a new bill · Nu. 230.00** ]
> [ Add to the 3:30 bill · Nu. 230.00 ] ← only when that bill has no group ordering by phone (D11)
> Decline

- **Accept as a new bill**: the new group's dishes go on a new bill. If the older group's session is still open, it becomes **settling** in the same transaction (its phones stop sending; its bill is untouched).
- The amount on each button is labelled as the new order's ("Accept · Nu. 230.00" is the new group's total, at the rates the chosen bill uses). The older bill's amount is in the sentence above, never on a button (fixes P5).
- **"Write it off" is removed from this card.** Writing off a bill is a decision about that bill, made on that bill's own card (3.6), with a reason.

**The "Tables ordering" card** shows the group's time and bill, and loses Close:

> **Table 1 · since 3:30 pm** · All served · Nu. 230.00
> Guest 1 (holds the table) · Guest 2 [Remove]
> [Nobody here?] (first 2 minutes only) [**Seat the next group**] [Cancel and write off this bill]

- **Seat the next group** (confirmation: "Table 1's group (since 3:30 pm) stops ordering from their phones. Their bill stays open; take payment at the counter as usual. The next group can scan and start a new order."). The session becomes settling. Use it when the next group is already sitting there, or when a group left its phones on the table.
- A settling group is shown under its table as "**Paying** · since 3:30 pm · Nu. 230.00" with only **Cancel and write off this bill**. It disappears when the bill is paid or written off.
- Every write-off on this card acts on **that group's bill only**, never on another group's bill at the same table.

**What the older group's phones see when they are settling**: the bill and the dishes, read-only, with "Your order is closed. Pay at the counter when you are ready." If they want one more dish, a waiter adds it to their bill (3.4). A settling session ends when its bill is paid or written off, or after `session_idle_minutes` (120 by default), and its names are cleared then, as for every close.

### 3.4 The staff screens (Orders → Tables, Add order, kitchen and bar, receipts)

- **Orders → Tables**: one card **per bill**. A table with two bills shows two cards next to each other: "Table 1 · since 3:30 pm" and "Table 1 · since 4:30 pm". The occupied count stays "tables occupied" (a table with two bills counts once).
- **Add order on a table that has a bill**: the panel asks "**Add to the 3:30 bill**" or "**Start a new bill**". Today it can only edit the one bill ("This table already has an active order. Use edit instead.").
- **Kitchen and bar**: a ticket's table label gets the time **only when its table has two or more open bills**: "T1 · 3:30" and "T1 · 4:30". With one bill nothing changes ("T1"), so the screens stay as simple as they are. A Bulk group lists the two bills separately ("T1 · 3:30 ×1, T1 · 4:30 ×2") and never merges their notes.
- **Moving a bill to another table** ("Switch table"): allowed into a table that already has bills. Refused, in plain words, only when **both** tables have a group still ordering by phone: "Table 2 has a group ordering from their phones. Move this bill after one of the groups has finished." The bill's own group moves with it (and only that group).
- **Receipt**: unchanged. A receipt is already per bill and carries its own order reference (`app/receipt/[paymentId]/page.tsx:99-120`).

### 3.5 Declines (PR 1)

Every Decline button (first order, large order, join request, continue a tab) opens the existing `ConfirmDialog` (`components/ui/ConfirmDialog.tsx`) before anything is sent:

| Card | Dialog title | Dialog text | Buttons |
|---|---|---|---|
| First order | Decline Table 1's order? | The guests get their list back and can send it again. | Keep it · **Decline** |
| Large order | Decline this order from Table 1? | The table gets the dishes back to split the order. | Keep it · **Decline** |
| Wants to join | Say no to guest 3 at Table 1? | Guest 3 is told and can ask again. | Keep it · **Say no** |
| Continue the tab | Say no to the group at Table 1? | Their earlier bill stays unpaid. They can start a new order. | Keep it · **Say no** |

On the server, **a declined first order goes back to the group as a draft** instead of closing the table (D6). This reuses what already happens when the owner does not answer in time (`returnFirstOrderToDraft`, `service.ts:185`):
- the request becomes `declined`; the held submission is cancelled; the dishes return to Our order, unlocked, with their version bumped (so an old Send is refused);
- the session goes back to `draft` and stays with the same captain and members;
- **no phone is blocked** (the `blocked_until` update in `first-order.ts:349-352` is removed);
- after the third Decline of the same group (D10) the session closes as `declined`, still without a block.

The captain's phone shows, in the order bar, where it stays until the next Send: "**The restaurant didn't accept this order.** Check your list and send it again." (No "ask at the counter".) A member's phone shows the same. The expiry case keeps its own words, "We couldn't confirm your table in time. Send your order again.", so the guests can tell the two apart. To tell them apart, the member view gains `lastFirstOrder: "declined" | "expired" | null`.

What is removed: the Undo toast (`TableRequests.tsx:146-165`) and `UNDO_TOAST_MS`. The server keeps answering `undo_decline` for one release (an owner screen from the previous build may still send it): it answers "That was already answered." once the group is a draft again. The `undo_seconds` setting stays: the stations and the owner's dish status still use it.

Also in PR 1, the join-decline screens drop "or ask at the counter" (`TableGate.tsx:100,103`): "The restaurant said no. If that was a mistake, ask to join again."

### 3.6 Write-offs (PR 2)

**Every write-off keeps what it threw away**, on the bill itself:
- `written_off_amount`: the bill's total at the moment it was written off;
- `write_off_note`: the owner's reason (required, 3 to 200 characters, as today);
- `write_off_dishes`: how many portions were waiting, being prepared, ready and served (the numbers the write-off dialog already shows);
- `written_off_by` and `written_off_at`, as today.

The three write-offs that a person does all fill them:
| Path | Today | After |
|---|---|---|
| "Cancel and write off unpaid bill" (`closeTableSession`, reset) | Lines cancelled, bill at Nu. 0, reason `empty`, amount only in the event log | Amount, note and dishes captured **before** the lines are cancelled; reason `owner`. It acts on the group's own bill only (PR 3) |
| "Write it off" on a first order (`decideFirstOrder`, `new_party`) | Writes off **every** unpaid bill at the table; no note | Removed from the card (3.3). The server keeps accepting it for one release and records the amount |
| `writeOffTab` (`lib/sessions/tab.ts:19`) | No screen calls it | Called by a new **Write off** item on the bill's card on Orders → Tables (owner only), with the same dialog and required reason. This is how a waiter-taken bill is written off (P9) |

Empty bills cleared by the system (reason `empty`, Nu. 0, no person) are not listed (D8).

**The Transactions page** lists payments and write-offs together:
- A **Type** filter next to Method: All (default) · Payments · Write-offs. In the URL as `type=all|payments|written_off`, parsed in `lib/utils/transactions-query.ts`.
- A write-off row: Date (when it was written off) · Type "**Written off**" (a muted red badge) · Table "Table 1 · since 3:30 pm" · Amount "Nu. 230.00" shown as not received · Reason. Details: who wrote it off, the reason, the dishes and where they were.
- The header counts both: "12 transactions". Under the filters, one line: "**Received Nu. 4,560.00 · Written off Nu. 230.00**".
- Search also matches the reason and the table number. Choosing a bank hides write-offs (they have no bank).
- Write-offs are **never revenue**. Payments keep their totals exactly as today.

The page reads with one SQL query (`UNION ALL` of `payments` and the listed write-offs, ordered by time, with `LIMIT/OFFSET`) through `query()`, instead of the current JS-side search over up to 5,000 rows. The payment rows keep the same shape (`Payment`), so the receipt link, split details and the participant edit are unchanged.

---

## 4. Data model and migrations

Migrations follow the expand-then-contract rule (CLAUDE.md, plan 14.9): the previous app version must keep working after each one.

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

### 4.2 No migration in PR 3 and PR 4

PR 3 and PR 4 change only code. Both unique indexes stay, so nothing can create a second bill yet, but every read, lock, placement and trigger-facing query is already written for several (section 6).

The one database function that picks "the table's bill" is `table_session_empty_since` (`018:35-48`: `LIMIT 1` with no order). It and the two triggers in 4.3 are replaced in migration 040, together with the index change; until then there is only one bill, so they are still correct.

### 4.3 Migration 040: several bills per table (PR 5)

1. `table_sessions.status` CHECK gains `'settling'`; `close_reason` CHECK unchanged (a settling session closes as `paid`, `unpaid_walkout`, `idle`, `owner_reset`, `table_replaced`).
2. The one-live-session index becomes two:
   - `table_sessions_one_starting_per_table` on `(table_id) WHERE status IN ('draft','awaiting_staff')`;
   - `table_sessions_one_ordering_per_table` on `(table_id) WHERE status = 'open'`.
   Settling sessions are not limited.
3. **Drop** `orders_one_pending_order_per_table_idx`. Add a plain index on `(table_id) WHERE payment_status = 'pending'` for the reads that used it.
4. `table_session_empty_since(s)` reads `s.order_id` instead of "the table's pending order".
5. `orders_close_session_on_payment`: closes the sessions whose `order_id = NEW.id` (open or settling) as `paid`. A legacy open session with no `order_id` at the same table still closes as today.
6. A new trigger on `payment_status → 'written_off'` closes the sessions whose `order_id = NEW.id` as `unpaid_walkout` (names cleared by the existing close trigger).
7. `orders_move_session_with_table`: moves the sessions whose `order_id = OLD.id`, and **no longer closes** sessions at the target table (the target may have its own groups). The "both tables have a group ordering by phone" refusal is checked in `switchOrderTable` before the update, and the new index makes a race fail safely.
8. `table_session_expiry_reason`: a settling session is `idle` after `session_idle_minutes`; it is never `empty_timeout`.

Is this safe for the previous version (PR 3 and PR 4 code)? Yes, because that code already reads several bills and knows `settling` (section 5). It is **not** safe for anything older, which is why PR 5 must ship in a later release than PR 3 and PR 4.

---

## 5. Release order and rollback (answers "decision 4")

The previous version must keep working after a new schema is live, because `deploy.sh` runs migrations first and a rollback restores the app, not the schema.

| Release | Ships | Can a table have two bills? | Rollback target | Why the rollback is safe |
|---|---|---|---|---|
| R1 | PR 1, PR 2 (migration 039) | No | today's app | 039 only adds nullable columns |
| R2 | PR 3, PR 4 (no migration) | No (both indexes still there) | R1 | no schema change |
| R3 | PR 5 (migration 040) | **Yes** | R2 | R2 already finds every bill by its id, reads several bills per table and treats `settling` as "not ordering" |

So there is no on/off switch. R3 must not be released until R2 has been deployed. Releasing R2 and R3 on the same day is fine as long as they are separate deploys.

The compatibility check of plan 14.9 (S42) runs R2's tests against a database that R3 has written to (two bills on one table, a settling session).

---

## 6. Code changes for several bills (PR 3, PR 4, PR 5)

The inventory below lists every place that looks a bill up by its table. "By bill" means: by `table_sessions.order_id` for a group's bill, by an explicit order id for staff actions, and by "every bill at this table" only where that is really meant.

### 6.1 Services and SQL (PR 3)

| Where | Today | Change |
|---|---|---|
| `lib/orders/service.ts:470-545` `placeAcceptedCustomerLines` | Appends to "the table's pending order" (`rows[0]`, no ORDER BY); a 23505 becomes `unpaid_tab` | Takes `orderId` (the group's bill) or `null` (create a new bill). Locks that bill only. No 23505 path |
| `lib/sessions/rounds.ts:309` `sendRound`, `:601-614` `decideLargeOrder` | Place by table | Place on `session.order_id` |
| `lib/sessions/rounds.ts:471-514` `listLargeOrderCards` | `LEFT JOIN orders ON table_id` duplicates a card per bill | Join on the session's `order_id` |
| `lib/sessions/rates.ts:15-25` `ratesFor` | Rates of "the table's pending order" | Rates of the group's bill, else the restaurant's |
| `lib/sessions/first-order.ts:189-242` `listFirstOrderCards` | Three scalar subqueries by table: **a second bill makes Postgres fail and the whole Requests board and the owner's bell return 500** | One lateral join listing the table's other bills (id, since, total, whether a group is ordering by phone) |
| `first-order.ts:401-441` Accept | Rates and write-off by table | Accept as new bill / add to a named bill; the older open session becomes settling in the same transaction (PR 5) |
| `lib/sessions/service.ts:225-289` `lockTableOrders`, `lockSessionOrderFirst` | Lock every pending bill at the table, then the session | Lock the session's own bill (plus, when a decision needs it, the other named bill), always in id order, then the sessions in id order. Lock order stays "bills, then sessions" |
| `service.ts:296-309` `writeOffEmptyTab(table)` | Writes off every empty bill at the table | `writeOffEmptyBill(orderId)`. Callers: expiry, reset, nobody-here, `writeOffTab` |
| `service.ts:314-333` `readTabAtStake(table)` | `max(total)`, `min(id)`, dishes summed over every bill | `readBillAtStake(orderId)` |
| `service.ts:1095-1111` `readStaffSessions` | One session per table; bill by table | Every open and settling session, each with its own bill and `since` |
| `service.ts:1168-1231` `closeTableSession` (reset) | Cancels every line at the table, writes off every bill, unblocks every phone | Acts on the group's bill and session only; still revokes resume for that table's idle-closed sessions; unblocks phones at the table (as today) |
| `lib/orders/service.ts:555-585` `cancelTableLines` | Every bill at the table | `cancelBillLines(orderId)` |
| `lib/sessions/tab.ts:19-62` `writeOffTab` | Closes **every** open session at the table | Closes the bill's own session(s) only (the 040 trigger also does it) |
| `tab.ts:71-105` `nobodyAtTable` | Empty write-off by table | By the session's bill |
| `service.ts:200-217` `liveSession`, `:591-600` `tableHasLiveSession`, `startDraft`, `requestJoin` | One live session | Read the starting and the ordering session separately; `startDraft` refuses only when a group is starting, or a group is ordering and is not all served (3.2) |
| `lib/sessions/resume.ts:87-89,129-134,192,395` | Any live session at the table blocks or supersedes a resume | A resume is offered only when no group is ordering at the table (unchanged rule, read with the new statuses) |
| `lib/sessions/elsewhere.ts`, `table-order.ts` | Already by `s.order_id` | None |
| `lib/actions/order/actions.ts:203-275` `getTablesWithOrderStatus` | `active_order` = the first match | `active_orders: Order[]` (oldest first), with `since` |
| `actions.ts:445-456` `createOrder` | Refuses when the table has a bill; **with two bills `.maybeSingle()` errors, the error is ignored and it inserts** | Takes `newBill: boolean` (PR 5); without it, refuses as today, reading with `.limit(1)` so the check is correct with several bills |
| `actions.ts:625-722` `switchOrderTable` | Target must have no bill; same `.maybeSingle()` hole | The rule in 3.4 |
| `actions.ts:352-379` `getActiveOrderForTable` | Unused | Deleted |
| `lib/staff/attention.ts:67-81` | Fails with the board if `listFirstOrderCards` fails | Covered by the fix above |

### 6.2 Screens (PR 4 reads, PR 5 actions)

| Where | Change |
|---|---|
| `lib/types/order.ts:40-49` `TableWithOrder` | `active_orders: Order[]` (keep `active_order` as the oldest, for one release) |
| `app/owner-dashboard/order/order-client.tsx` | Cards per bill; the realtime handlers (`handleOrderInsert` 241-284, `handleOrderUpdate` 286-587) update the bill by id instead of replacing "the table's order"; unread counts and notifications keyed by bill |
| `components/order/TableGridView.tsx`, `TableAccordionList.tsx` | One card per bill with "since 3:30 pm" when the table has two; "Add order" offered on a busy table (PR 5) |
| `components/order/AddOrderPanel.tsx`, `lib/client/order-draft.ts` | "Add to the 3:30 bill / Start a new bill"; the unsent draft is stored per table **and** bill |
| `components/order/SwitchTableDialog.tsx` | Targets include tables with bills (PR 5) |
| `components/requests/TableRequests.tsx`, `WriteOffDialog.tsx` | 3.3 and 3.5; dialog title "Cancel Table 1 (since 3:30 pm) and write off its bill?" |
| `lib/orders/service.ts:1048-1139` `readStationQueue`, `readStationCancellations`, `readReadyLines` | Return `since` and `table_bills` (how many open bills the table has) |
| `lib/utils/station-queue.ts:57-58,104-130`, `components/station/StationScreen.tsx` | Label "T1 · 3:30" when `table_bills > 1`; Bulk breakdown keyed by bill, not `table_number`; "2 new orders" counted per bill as today |
| `components/customer-menu/TableGate.tsx`, `useSharedOrder.ts`, `OrderBar.tsx` | The "new group?" screen (3.2), the settling view (3.3), the decline message (3.5) |
| `app/owner-dashboard/transactions/page.tsx`, `components/order/TransactionsTable.tsx`, `lib/actions/payment/actions.ts`, `lib/utils/transactions-query.ts` | 3.6 |

---

## 7. Pull requests

Each PR goes to `development`, is reviewed and merged by the author, and is tested with the automated suites **and** browser simulations with the seed users (section 8). Days are working days for one developer.

| PR | Branch | Scope | Tests | Days |
|---|---|---|---|---|
| 1 | `fix/decline-confirm` | 3.5: confirmation dialogs on every Decline, first-order Decline returns to draft without a block, the third Decline closes, the phone's message, P5 labels, `TableGate` wording | DB: decline → draft, list back and unlocked, no `blocked_until`, old Send refused (version), third decline closes; `undo_decline` answers "already answered". Unit: member view `lastFirstOrder`. Sims S6, S7 | 1.5 to 2 |
| 2 | `feat/write-off-records` | Migration 039 + backfill; amount/note/dishes in every write-off; Write off on the Tables bill card; Transactions type filter, rows, totals, SQL union | DB: each path records the right amount before lines are cancelled; backfill from `table_reset` events; empty write-offs not listed; paging and totals with both kinds; another restaurant's write-offs never listed. Sims S8, S9 | 2.5 to 3 |
| 3 | `refactor/bill-not-table` | 6.1 (services, SQL, actions) with no behaviour change | DB: every existing test passes; new tests build two pending bills **directly in SQL with the index dropped in the test database** and check each service touches only its own bill | 3 to 4 |
| 4 | `feat/staff-per-bill-views` | 6.2 read side: Tables cards per bill, station labels, realtime handlers, types | Unit: `station-queue` labels and Bulk keys with two bills at one table; order-client reducers. Sim S5 on a test database with two bills | 1.5 to 2 |
| 5 | `feat/next-group` | Migration 040; 3.2 guest screens, 3.3 owner card and Seat the next group, Add order "Start a new bill", Switch table rule, settling view | DB: the 040 rules (pay one bill closes only its group; write-off closes only its group; move moves only its group; two starting groups refused; all-served check); S42 compatibility (R2 code on R3 data). Sims S1 to S4, S10 | 3 to 4 |

Total: **11.5 to 15 days**.

---

## 8. Test plan

### 8.1 Database tests (`npm run test:db`)

Every new SQL rule gets a DB test (CLAUDE.md). In addition to the per-PR list above:
- **Lock order**: a payment of group 1's bill at the same moment as Accept of group 2 at the same table, and as a Send of group 1, never deadlock (`withTransaction` with `lockTimeoutMs`).
- **Privacy**: the "new group?" answer carries no name, dish or amount; staff reads still carry no name (T24).
- **Expiry**: a settling session expires as `idle` after `session_idle_minutes`, clears its names, and leaves its bill pending.
- **Sweep**: the expiry sweep writes off only the empty bill of the expiring session, never another group's.

### 8.2 Browser simulations (seed restaurant, local only)

Scripts like the one in Appendix A (Playwright, owner `owner@tohzawasho.test`, `waiter1`, `kitchen1`, phones at 390 × 844). Each reports PASS/FAIL with timings in the PR body.

| # | Flow | Expected |
|---|---|---|
| S1 | Group 1 orders, is served; group 2 scans | "Are you a new group?" → Start a new order → owner "Accept as a new bill" → two cards "since 3:30" and "since 4:30"; group 1's phones read "Your order is closed. Pay at the counter" |
| S2 | Group 1 still has a dish being prepared; group 2 scans | Only "Ask to join Pema" |
| S3 | Owner taps "Seat the next group" on group 1 | Group 1 settling; the next phone that scans starts a new order with no join question |
| S4 | Group 1 pays while group 2 is ordering | Group 2's session, bill and kitchen tickets untouched; group 1's card and phones end |
| S5 | Kitchen with two bills at T1 | "T1 · 3:30" and "T1 · 4:30"; a Bulk group lists them separately; one bill shows plain "T1" |
| S6 | Owner declines a first order | Dialog first; Keep it changes nothing; Decline → the phone's message, the list is back, Send works again; no blocked phone on Requests |
| S7 | Three declines of the same group | The third closes the group's order, no block, the phone can start again |
| S8 | Write off from Requests (group bill) and from Orders → Tables (waiter bill) | Both on Transactions with amount, reason and name; payments total unchanged; the Type filter and search work |
| S9 | Transactions with a bank chosen | Write-offs hidden |
| S10 | Waiter "Start a new bill" on a busy table, then Switch table | A second card; a move into a table where both groups order by phone is refused in plain words |

---

## 9. Questions for the reviewers

1. D8: should automatic Nu. 0 write-offs stay off the Transactions page?
2. D9: should "Nobody here?" keep its 24-hour block?
3. D10: is three declines per group the right limit before the group's order ends?
4. D11: should "Add to the 3:30 bill" be hidden while that group is still ordering by phone?
5. 3.3: should "Seat the next group" be offered while the group still has dishes not served (the button would say so in its dialog), or only once all are served?
6. 3.2: the "since" time is the moment the owner accepted the first order. Is that the time the staff think of, or would they rather see when the group sat down (the draft's start)?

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
