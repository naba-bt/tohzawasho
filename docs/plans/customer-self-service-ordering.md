# Plan: customer self-service ordering, kitchen/bar routing, sold-out labels and bulk consolidation

Status: **proposal for review, revision 2 (after owner feedback). This PR contains no code.**
Base: `development` at `ded9a62` (all line references below are to that commit).
Reviewer: Hemanthlepcha. Decisions are in section 17; the owner's answers so far are recorded there and in Appendix C.

### What changed since revision 1

| Area | Revision 1 | Revision 2 (this file) |
|---|---|---|
| Who may order | Table session opened by staff, or by staff approving the first order | **The customer checks in by location (once per phone, re-checked at every send).** No routine staff approval. Staff are asked only in exceptions |
| Groups at a table | Join code for extra phones | **One shared basket per table; one person, the "captain", sends the order.** Everyone else adds items. No join code |
| Roles | owner, cashier, kitchen, bar (waiter removed) | **owner, kitchen, bar, and the existing waiter kept as an optional role.** No cashier. The owner closes tables, handles bills and marks items served |
| Served | waiter, cashier or customer | **Owner, or a waiter where the restaurant has one (as today).** The customer never marks anything |
| Consolidation | 10-minute window | **5-minute rolling window, notify only, no delay** |
| Sold out | manual or daily reset | **Sold out until the owner resets it.** No automatic reset |
| Opening hours check | block outside hours | **Dropped** (the location check covers it) |
| Notifications | sound only | **Sound and push notifications, plus an "alarm until acknowledged"** |
| Ease of use | not covered | **New rules for non-technical customers and owners** (sections 8.3, 9.5, 9.6) |
| Phone identity | cookie assumed to identify a phone | **A cookie identifies a browser, not a phone** (section 7.7, threat T18); the design tolerates one person appearing twice |

---

## 0. How to read this

| If you want to... | Read |
|---|---|
| Understand the whole idea in two minutes | section 1 |
| Check what the code does today | section 3 |
| Check the security design | sections 6 and 7 |
| See the customer and staff screens as flows | sections 8, 9 and 10 |
| See sold out, kitchen and bar routing, and consolidation | sections 11, 12 and 13 |
| See the database and API changes | section 14 |
| See what can go wrong | section 15 |
| Decide what we build first | section 16 |
| Answer the open questions | section 17 |
| See how we will test it | section 19 |

**What I need from the review:** (a) is the check-in and captain model in section 7 safe enough, (b) do you agree with normalizing order lines (section 14.2) before the cutover, (c) answers or objections to the open items in section 17, (d) anything missing from the threat model or the edge-case list.

---

## 1. Summary

Four requirements, one security concern.

1. **Customer self-service ordering.** Customers scan the table QR code, add items to a basket and send the order themselves. No waiter takes orders.
2. **Sold-out labels.** An unavailable item is shown to customers as **Sold out**, clearly, and cannot be ordered.
3. **Bulk consolidation.** Orders from different tables inside a 5-minute window are combined into one prep list, and the kitchen is notified.
4. **Kitchen and bar split.** Drinks go to the bar, food goes to the kitchen. Restaurants without a separate bar send everything to the kitchen.
5. **Security.** Only people actually at a table may order from it. An old scan, a shared link or a remote person must not be able to order.

The design in one paragraph: the public QR link only ever **shows the menu**. To add items and order, a customer **checks in**: the phone shares its location once and the server confirms it is near the restaurant. Everyone at a table shares **one basket**; each item shows who added it. The first person to check in is the table's **captain** and is the only one who presses **Place order**, so a stranger's items never reach the kitchen unless the captain sends them. The location is checked again at every send, so leaving the restaurant ends the ability to order. The owner is asked only in exceptions (location cannot be confirmed, an unusually large order) and can undo a suspicious table with one tap. Each order line is tagged **kitchen** or **bar** when it is placed. A **batch** groups the lines placed in a 5-minute window so the kitchen sees one combined prep list. Everything is **per restaurant, configurable, and off by default**, so existing restaurants see no change until the owner turns it on.

What this plan changes in the existing system:
- the `waiter` role is **kept** as an optional role and its behaviour does not change (it is used in 99 places in 22 files, so removing it would have been the largest part of the work); a new `bar` role is added; there is no cashier,
- order lines move from a JSON column into their own table (recommended, section 14.2),
- customers get public, cookie-authenticated endpoints; every one of them must authenticate itself, because `/api/*` bypasses the proxy,
- staff screens get push notifications, an installable app mode and an alarm that repeats until someone acknowledges a new order.

---

## 2. Scope, assumptions, glossary

### In scope
Customer ordering through the QR code; check-in and table sessions; the shared basket and captain; sold-out handling; kitchen/bar routing; bulk consolidation; the staff screens needed to run all of that; the role changes; push notifications; the database changes; tests and a rollout plan.

### Not in scope (for now)
Online payment (payment stays at the counter, recorded by the owner); delivery or take-away flows; kitchen printers; loyalty or customer accounts; multiple languages; set-menu or combo items that span stations; table reservations.

### Assumptions
- **No flow depends on a waiter, and there is no cashier.** Staff accounts are: owner, kitchen, bar (optional), and waiter (optional, kept as it is today).
- The owner is at or near the counter during service, handles bills and closes tables.
- The production site is still on Supabase. All of this is built on `development` (plain Postgres). Nothing here reaches production before the cutover.
- Customers are anonymous. We collect no names, phone numbers or other personal data. An optional first name for the basket is the only text a customer types about themselves.
- The restaurant has a staff device (phone or tablet) for the owner, and one for each station, open during service.

### Glossary

| Term | Meaning |
|---|---|
| **Table** | A physical table with a QR sticker. Row in `restaurant_tables`. |
| **Tab** | The open `orders` row of a table. Today at most one per table (unique index), completed by payment. |
| **Check-in** | The location check that lets a phone add items and order. Done once per phone and table, and repeated silently at every send. |
| **Table session** | The period during which people at a table may order. One open session per table. |
| **Device** | One browser on one phone inside a session. (A different browser on the same phone is a different device, section 7.7.) |
| **Captain** | The device allowed to press Place order for the table. The first device to check in. In the screens we say "You are placing the order for the table", not "captain". |
| **Guest** | Any other checked-in device. Can add items and see everything, cannot send. |
| **Basket** | The shared list of items not yet sent. Each item shows who added it. |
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
| F5 | Roles: `super-admin`, `restaurant-owner`, `waiter`, `kitchen`. `waiter` appears in 99 places in 22 files. | `db/local/001_schema.sql` L24; proxy, employee screens, status dropdown, payments, analytics |
| F6 | Waiter and kitchen can only reach the order page. Kitchen cannot open receipts. | `proxy.ts` L122 to L185 |
| F7 | Availability: `menu_items.is_available`. The customer card already shows a "Currently Unavailable" overlay and blocks the tap. Owners toggle it in Menu Setup. | `MenuItemCard.tsx` L128 to L133; `client.tsx` L69; `categoryCard.tsx` |
| F8 | **The server does not check availability when an order is placed.** Only the staff search hides unavailable items. | `buildOrderItems`, `actions.ts` L971 |
| F9 | The public menu page is cached for **900 seconds**, so an availability change can take up to 15 minutes to show. | `app/t/[token]/page.tsx` L10 |
| F10 | `createOrder` accepts `gst_rate` and `service_charge_rate` **from the client**. | `CreateOrderDTO`, `lib/types/order.ts` L50 |
| F11 | No transactions and no row locks anywhere in `lib/`. Status changes read the JSON array, change one entry and write it back, so two simultaneous updates can overwrite each other. | `updateItemStatus`; `grep FOR UPDATE lib` finds nothing |
| F12 | Realtime: a Postgres trigger sends ids only; one `LISTEN` connection per server process; the SSE stream is **per business**, not per table or station. | `db/local/005_order_notify.sql`; `lib/realtime/orderChanges.ts` |
| F13 | Rate limiting exists for sign-in, with a fixed list of kinds in a CHECK constraint. | `lib/auth/rate-limit.ts`; `db/local/010_auth_attempts.sql` |
| F14 | Categories have no "kitchen or bar" field. Menu templates are classified `food` or `beverage` in code. | `lib/data/menu-templates.ts` L1052 |
| F15 | `/api/*` bypasses the proxy. Every endpoint must check who is calling. | project rule, `CLAUDE.md` |
| F16 | About 10 files read the order-line shape: `lib/types/order.ts`, order actions, payment actions, analytics actions, the receipt page, `OrderSummary`, `PaymentDialog`, `TableGridView`, `AddOrderPanel`, `order-client`. | grep for `OrderItemDetail` and `.items` on orders |
| F17 | The business has no stored location and no stored network information. The page is served over HTTPS in production, which browsers require for location. | `business_information` has no coordinates; deployment plan |

Two of these are existing weaknesses that this feature would make worse, so they are part of the plan: **F8** (no availability check on the server) and **F11** (lost updates when two people change the same order).

---

## 4. Design principles

1. **The server never trusts the browser.** Prices, tax rates, business, table and station always come from the database or the session. The browser sends only item id, size id, quantity and a note.
2. **Viewing is public, ordering needs a check-in.** The QR link and the legacy `/menu/<business>/<table>` link only ever show the menu.
3. **Nothing reaches the kitchen unless the captain sends it.** Guests can add to the basket; they cannot cause an order.
4. **Automatic when confident, a human tap only when not.** Staff are never asked in the normal case.
5. **We never rely on identifying a phone.** A cookie identifies a browser. The design must work when one person appears twice or hops between browsers.
6. **One tab per table stays.** Customers add lines to the table's open order. Bill splitting keeps working as it does today.
7. **Stations are views over lines, not separate orders.** One order, many lines, each line tagged with its station.
8. **Everything is configurable per restaurant and off by default.** A restaurant that changes nothing sees no change.
9. **Staff can always override.** The owner can still place and edit orders (phone orders, guests without a phone).
10. **Fail closed.** If a check cannot be done (database error, unknown role), the answer is "no".
11. **No timers in memory.** Expiry and batch windows are decided from timestamps in the database, so a restart or a second server instance never loses or duplicates them.
12. **Plain words, few buttons.** Customers and owners are not technical and are busy. Section 8.3 and section 9.5 set the rules.

---

## 5. Roles

Roles: `restaurant-owner`, `kitchen`, `bar` (new), `waiter` (**kept, optional**), `super-admin` (unchanged). There is **no cashier**: the owner closes tables, handles bills and marks items served (decision D2, answered).

The waiter role is **not removed** (decision D17, answered). Customer ordering does not need a waiter, and no flow in this plan depends on one. The role stays for restaurants that still want a person taking orders or serving. A waiter keeps what the role does today and gains nothing new: place or edit an order for a table (staff ordering) and mark ready lines served. Waiters cannot answer owner requests, close tables, take payment or change settings. Restaurants that do not use waiters simply have none.

| Action | Owner | Waiter (optional) | Kitchen | Bar |
|---|---|---|---|---|
| Answer an "OK or No" request (location not confirmed, large order) | yes | no | no | no |
| Undo a suspicious table ("Nobody at this table") | yes | no | no | no |
| Reset, close or move a table | yes | no | no | no |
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

Assumption: the QR link is **not a secret**. It is printed, photographed and forwarded. Security must come from the check-in and the captain rule, not from hiding the link.

| ID | Threat | How it happens | Mitigation | Residual risk |
|---|---|---|---|---|
| T1 | **Old scan.** A customer scanned the table yesterday and orders again from home. | Phone still has the page or cookie. | Ordering needs an open session and a current location. Location is **checked again at every send**, so a phone that has left the restaurant is refused. Sessions end by owner action, by idle expiry (2 hours without orders) or when the QR is replaced. | None for ordering while away. |
| T2 | **Shared link.** A customer forwards the link; a remote person opens it. | Link has no secret. | The link only shows the menu. Adding items needs a check-in; a far-away phone fails the location check. | Someone who fakes GPS (T19). |
| T3 | **Outsider at another table or in the building.** Someone nearby scans table 5's QR (or a photo of it). | The link is public and location cannot tell table 5 from table 6. | Their items go into the shared basket only. **Nothing reaches the kitchen unless the captain presses Place order**, and the captain sees who added what and can remove them with one tap (the phone is then blocked from that table). One browser can be in one table at a time. The owner sees "Table 5 is ordering" with a one-tap "Nobody at this table". | A prankster who becomes captain of an empty table (T17). Location cannot fully separate neighbouring tables. |
| T4 | **Fake or swapped sticker.** Someone covers table 5's QR with a link to another site or another table. | Physical access. | Tokens are random (12 hex characters, so they cannot be guessed); the page header always shows restaurant name and table number so a wrong table is obvious; "Replace QR" already exists and now also closes live sessions; staff check stickers daily. | A sticker pointing to a different website cannot be prevented by software. |
| T5 | **Spam or bots.** A script submits many orders. | Public endpoint. | A script first needs a check-in from a phone that reports a position near the restaurant; per-device and per-session rate limits and size caps (section 7.10); an unusually large order waits for the owner's OK; owner kill switch "Pause customer ordering". | A determined attacker with faked GPS. Caps limit the damage. |
| T6 | **Price or id tampering.** Edited requests change prices or tax. | Browser sends numbers. | The browser sends only ids and quantities. Prices, tax and service charge are read from the database. This also fixes F10 for staff ordering. | None. |
| T7 | **Ordering sold-out items.** A stale page or a script orders an unavailable item. | F8: no server check. | Every submission is validated against live availability; sold-out lines are rejected with a clear message (section 11). | None. |
| T8 | **Double submission.** A retry or double tap creates two orders. | Slow network. | A client-generated request id per submission; the database rejects a repeat (unique per device and request id). | None. |
| T9 | **Session theft or fixation.** Someone takes or plants a session token. | Token in a URL, or guessable. | 256-bit random token, only its hash is stored (like staff sessions), `HttpOnly`, `Secure`, `SameSite=Lax`, never put in a URL, a new token for every session. | Malware on the customer's phone. |
| T10 | **Cross-table or cross-business access.** A session for table 5 orders for table 6 or another restaurant. | Tampered ids. | The table and business are taken only from the session record, never from the request. Every query is scoped by them. Tests try to cross over (section 19). | None if tests stay in place. |
| T11 | **Staff misuse.** Lines deleted after serving, orders quietly changed. | Insider. | Audit table for session and line events; cancelling needs a reason; served lines cannot be deleted. | An owner changing their own records. |
| T12 | **Walk-out.** Without waiters, nobody notices a table that left. | No one watching. | Open tables older than a threshold are highlighted; closing an unpaid table needs a reason, writes the tab off and is reported. | Customers can still leave; this only makes it visible. |
| T13 | **Kitchen flood.** Many orders arrive at once (attack or rush). | Normal busy period or abuse. | Per-session and per-business caps; owner "Pause customer ordering" switch; batches reduce noise. | Real rushes still need capacity. |
| T14 | **Script injection through notes or names.** Text contains markup. | Free text shown on staff screens. | Notes limited to 200 characters per line and names to 20, control characters removed, rendered as text only (React escapes), never inserted as HTML; same rule for printed bills. | None. |
| T15 | **CSRF on customer endpoints.** | Cookie sent by another site. | `SameSite=Lax` cookie, JSON bodies only, and a same-origin check on every state-changing endpoint. | None. |
| T16 | **Privacy.** Location is sensitive. | Location is requested from customers. | Location is used only at the moment of check-in and send. **Only the result is stored** (inside, outside or unknown, with a distance bucket), never the coordinates. One functional cookie. Sessions and devices pruned after 30 days by the existing cleanup job. The permission text says exactly this. | None. |
| T17 | **Captain squatting.** A prankster checks in first at an empty table and blocks the real guests from sending. | First device to check in becomes captain. | A session where nothing is sent within **10 minutes** closes by itself; a guest can tap "I'll place the order", the captain gets an Allow button and with no answer in **30 seconds** the role passes automatically; the owner can reset the table. The prankster cannot send anything on behalf of others. | A short nuisance at worst. A fake captain who does send a fake order is caught by the owner alert and undo (T3). |
| T18 | **Browser switching and cleared cookies.** A second browser, an in-app browser (camera scanner, WhatsApp) or a private window on the same phone looks like a new person. | A cookie belongs to one browser. | The design never relies on knowing the phone: duplicates are harmless (two names for one person); a captain who switches browser takes the role back through the 30-second handover; the "one table per browser" check is a speed bump, not a wall. Location, the captain rule and the owner's undo do the real work. | A determined person hopping between browsers and tables. They still need the captain role to send. |
| T19 | **Location denied, inaccurate or faked.** | Permission refused, weak signal indoors or in a tall building, mock GPS. | Denied or unknown: the request goes to the owner for OK (default) or is refused (a setting). Inaccurate: the check uses the reported accuracy and a generous radius (preset 150 m); a reading that is too coarse counts as unknown. Faked GPS cannot be detected and is accepted as a residual risk: it needs deliberate effort and the captain rule still limits the harm. | Faked GPS. |

---

## 7. Check-in, tables and the captain

### 7.1 What a session is

A **table session** is a server-side record: this table, this restaurant, a status (`open` or `closed`), an expiry. Each browser that checked in holds a random cookie that maps to a **device** row inside the session, with a role: captain or guest. The cookie is not tied to the URL, so sharing the URL shares nothing.

### 7.2 Check-in: the decision

```mermaid
flowchart TD
    A["Customer taps Add on the menu"] --> B{"Ordering on and not paused?"}
    B -->|No| B1["Show: ordering is not available, please ask the owner"]
    B -->|Yes| C{"This browser already at another table?"}
    C -->|Yes| C1["Show: you are at Table X, ask the owner to move you"]
    C -->|No| D{"Where is the phone?"}
    D -->|Far from the restaurant| D1["Show: you seem to be away from the restaurant"]
    D -->|Near the restaurant or on its Wi-Fi| E{"Does the table already have people?"}
    D -->|Cannot tell| F["Ask the owner: OK or No"]
    F -->|OK| E
    F -->|No| F1["Show: the owner could not confirm you"]
    E -->|No| G["You place the order for the table"]
    E -->|Yes| H["You join the table and can add items"]
```

The location check in words:
- The restaurant's location is set once by the owner standing in the restaurant (section 9.3). The preset radius is **Normal, 150 m**; the owner can choose Small (60 m) or Large (300 m).
- The phone reports a position and an accuracy. The server compares the distance to the restaurant, allowing for the accuracy: **near** if the distance is at most the radius plus the reported accuracy (capped at 100 m). **Far** if it is clearly beyond that. **Cannot tell** if there is no position (permission refused, location off, no signal) or the accuracy is too poor (worse than 300 m).
- **Restaurant Wi-Fi is an optional extra.** If the owner added the restaurant's public network address, a phone connecting through it counts as near even without a position. Many restaurants have no guest Wi-Fi or guests do not use it, so nothing depends on it.
- **Cannot tell** goes to the owner as "OK or No" by default. A setting makes it a plain refusal instead (decision D16).
- The check runs at **check-in** and again **at every Place order** (with the permission already granted this takes a second or two). It also runs silently when the page is opened again. Leaving the restaurant therefore ends the ability to order (T1).

### 7.3 Who is the captain, and what can a guest do

- The **first device to check in** at an empty table becomes the **captain**. Everyone who checks in later is a **guest**.
- **Everyone adds to one shared basket.** Each line shows who added it ("Karma: Beer x2"). The basket updates live on every phone.
- **Only the captain can press Place order** (the setting "Who can send" can switch this to "anyone at the table", decision D15). Guests see "Pema is placing the order" and a button **Ask Pema to send**.
- **Captain handover.** A guest taps "I'll place the order". The captain's phone shows Allow or No. With no answer in **30 seconds** the role passes automatically (the captain probably left or their phone died). The server holds exactly one captain at any moment; if two guests ask at once, the first accepted request wins.
- **Remove someone.** The captain can remove a guest with one tap. Their unsent items leave the basket and that browser is blocked from this table for the session. The owner can undo this by resetting the table.
- **The owner can reassign the captain** or reset the table (everyone checks in again).

### 7.4 Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: first person checks in at the table
    Open --> Open: more people join and orders are sent
    Open --> Closed: owner closes the table
    Open --> Closed: nobody orders for 2 hours
    Open --> Closed: nothing sent within 10 minutes of the first check-in
    Open --> Closed: the table QR is replaced
```

Rules:
- **One open session per table.** Enforced by a unique partial index on `table_id` where the status is `open`.
- **Closing a session never completes the bill.** Idle expiry or an owner reset only stops ordering. The tab stays open until payment, so no revenue is lost. Recording the payment closes the session with reason `paid`.
- **"Idle" means:** the table has an open, unpaid tab and nobody has sent an order, changed the basket, asked for the bill or answered a request for **2 hours**. Having the page open, and the page's own live updates, do **not** count; otherwise a forgotten open phone would keep the session alive for ever. After a lock, a guest checks in again (automatic by location) and ordering resumes; no owner action is needed.
- **Empty timeout:** a session in which nothing was sent within **10 minutes** of the first check-in closes (T17).
- **Submissions still waiting for the owner's OK when a session closes** (for example payment is recorded at that moment) are rejected together with the session; the customer is told.
- **An unpaid tab from an earlier party blocks the next party.** The unique index allows only one open order per table (F2), so the next customers would silently add to the previous party's bill. Therefore, when a new session is about to open on a table that still has an unpaid tab, the owner is asked to choose: record its payment, **write it off** (new status `written_off`, section 13.4, shown as a loss in reports), or deliberately continue it. The guests never see this question; they see "The owner will be with you shortly" until it is answered.
- **Moving a table** (`switchOrderTable`) moves the session with the tab. Devices are bound to the session, not to the table id, so they keep working and the header shows the new table number.
- **Replacing or archiving the table's QR** closes the live session with reason `table_replaced`.
- **Re-scan after close:** the menu is shown read-only; the first tap on Add starts a new check-in.
- **The idle limit and the empty timeout are settings** (decision D8: idle 2 hours proposed).

### 7.5 When the owner is asked, and the one-tap undo

The owner is interrupted only in these cases:
1. **Location cannot be confirmed** (default policy "ask me"): "Pema wants to order at Table 5. We could not confirm the location. **OK** / **No**." OK checks that phone in as if confirmed.
2. **An unusually large order** (more than 15 lines, a setting): the submission waits as **held**, the kitchen is not told yet, and the owner sees "Table 5 sent 22 items. **OK** / **No**."
3. **Optional stricter mode:** a setting "Ask me before the first order of every table" for restaurants that want it. Off by default.

Always visible and never blocking: when a table sends its **first order of the session**, its card on the owner's screen shows **"Nobody at this table?"** for 2 minutes. One tap cancels the order, closes the session and blocks that browser for the day. This is the safety net for a fake order at an empty table (T3, T17). The kitchen has already been told, so a fake order may start being cooked; the kitchen's "Start" is a deliberate tap, which usually leaves time to undo.

### 7.6 Notifications for these events
New request, held order and bill request raise sound and push notifications to the owner (section 10). A new order raises them to its station.

### 7.7 The cookie, and why it is not a phone id

| Property | Value |
|---|---|
| Name | `tzs_table` |
| Value | 32 random bytes, base64url. Only the SHA-256 hash is stored. |
| Flags | `HttpOnly`, `Secure` (production), `SameSite=Lax`, path `/` |
| Lifetime | until the session ends; the server decides, not the cookie |
| Scope | maps to exactly one device in exactly one session. A new session issues a new token. |

**A cookie belongs to one browser, not to one phone.** Chrome and Safari on the same phone have separate cookies, so do the in-app browsers that camera scanners, WhatsApp and Facebook open, and so does a private window. Consequences, all accepted and designed for:
- The **same person can appear twice** (for example "Guest 2" and "Guest 3"). Harmless: both are checked in at the same table.
- A **captain who changes browser** loses the captain role on the new browser. They tap "I'll place the order" and the 30-second handover returns it.
- The rule **"one browser, one table at a time"** (check-in step C) stops casual table-hopping but can be bypassed with a second browser. It is a speed bump. The location check, the captain rule and the owner's undo are what actually protect us.

### 7.8 What every customer endpoint does first

1. Read the cookie, hash it, look up the device and its session.
2. Reject if the device is removed, the session is not open, or the session expired. Expiry is checked on every call, not by a timer.
3. Take `business_id` and `table_id` **from the session record**.
4. Apply rate limits (7.10).
5. Only then do the work.

### 7.9 What the guest and captain screens must never do
- Never show a technical word: no "session", "captain", "check-in", "token" (section 8.3 lists the plain words).
- Never ask the customer to type a code or sign in.

### 7.10 Limits (all configurable, these are the proposed defaults)

| Limit | Default |
|---|---|
| Lines per submission | 30 |
| Lines before the owner's OK is needed | 15 |
| Quantity per line | 20 |
| Note length per line | 200 characters |
| Name length | 20 characters |
| Submissions per device | 6 per 10 minutes; at least 10 seconds apart |
| Check-ins per IP address | 20 per hour |
| Orders per table per hour | 40 submissions |
| Bigger orders than the caps | placed by the owner |

Rate-limit events reuse the existing mechanism in `lib/auth/rate-limit.ts`; the `kind` list in `010_auth_attempts.sql` is extended (section 14.4).

### 7.11 Kill switches

- **Pause customer ordering** (owner, one tap): customers see "Ordering is paused, please ask the owner". The owner can still order. For rushes, kitchen problems or abuse.
- **Customer ordering enabled** (per restaurant, default off): the whole feature is invisible when off. It can only be turned on after the restaurant's location has been set.

---

## 8. Customer flow

```mermaid
sequenceDiagram
    participant C as Captain phone
    participant G as Guest phone
    participant S as Server
    participant O as Owner screen
    participant K as Kitchen or bar screen
    C->>S: Scan QR, tap Add, share location
    S-->>C: Checked in, you place the order for the table
    G->>S: Scan QR, tap Add, share location
    S-->>G: Joined Table 5
    G->>S: Add Beer x2 to the basket
    S-->>C: Basket updated (Karma: Beer x2)
    C->>S: Place order (location checked again)
    S->>S: Check items, prices, sold out, limits
    S-->>K: New lines for your station
    S-->>O: Table 5 is ordering, undo for 2 minutes
    K->>S: Preparing, then Ready
    S-->>O: Ready to serve
    O->>S: Serve all ready items for Table 5
    S-->>C: Status updates for the whole table
```

### 8.1 Screens and states

| Situation | What the customer sees | What they can do |
|---|---|---|
| Menu, feature off for this restaurant | The menu as today | Browse only |
| Menu, not checked in | The menu; the first tap on Add shows a short permission message (see 8.3) | Browse; add after the location check |
| Location being checked | "Checking that you are at the restaurant..." with a spinner | Wait |
| Alone at the table, or first to arrive | Basket, with "You are placing the order for Table 5" and a big **Send to kitchen** button | Add, change, send |
| Guest at a table with others | The same basket, each line with the name of who added it, and "Pema is placing the order"; a button **Ask Pema to send** and a small link "I'll place the order instead" | Add, change own items, nudge, ask for the role |
| Waiting for the owner | "The owner will confirm in a moment" | Wait or cancel |
| Owner said No | "We could not confirm your table. Please ask the owner." | Back to the menu |
| Far from the restaurant | "You seem to be away from the restaurant. Ordering works only at the restaurant." | Browse only |
| Order sent | Live status per line: **Sent**, **Preparing**, **Ready**, **Served** | Add more; cancel a line that is still Sent; ask for the bill |
| Item sold out while ordering | The item is greyed with a **Sold out** badge; a line already in the basket is flagged | Remove it; send the rest |
| Bill asked for | "The owner is coming with your bill" | Order more cancels the request |
| Paused | "Ordering is paused, please ask the owner" | Browse only |
| Table locked after 2 idle hours | "Tap Add to order again" | Tap Add; the location check repeats by itself |
| Offline or slow | The basket is kept; Send retries safely (same request id) | Wait |

Screen words versus stored values: **Sent** = `pending`, **Preparing** = `preparing`, **Ready** = `ready`, **Served** = `served`, **Cancelled** = `cancelled`.

The confirm screen says "You are ordering for **Table 5** at **Restaurant name**" in large type, so a customer who sat down at table 6 but scanned table 5's sticker notices before sending (E53).

### 8.2 Rules for the order itself

- A submission is **atomic**: all lines are accepted or none. If one line is invalid (sold out, removed from the menu), the server answers with the list of bad lines and nothing is saved; the basket marks them, the captain fixes it and sends again.
- The customer sees the **total** (items, tax and service charge) before sending; the bill is final at the counter (decision D12, answered).
- A customer can **cancel a line only while it is still Sent** (not yet Preparing; decision D9, answered). If the kitchen starts it at the same moment, whoever commits first wins and the other gets a clear message. Any guest can cancel their own lines; the captain can cancel any.
- A line the kitchen cannot make is cancelled by the kitchen with a reason, the item can be marked sold out in the same tap, the table sees a message, and the bill adjusts.
- Notes are per **line** (allergies, "no onions"), not one note for the whole order. Today there is only an order-level note (F3).
- **Customers never change a status.** They cannot mark food as served or received. Only kitchen, bar and owner move statuses (decision D3, answered).

### 8.3 Plain words and the permission message

The customer screens use short words and large buttons; no technical terms.

| Instead of | The screen says |
|---|---|
| Session, check-in | "Table 5" and "Ordering at Table 5" |
| Captain | "You are placing the order for the table" / "Pema is placing the order" |
| Handover | "I'll place the order instead" |
| Basket | "Our order" (a shared list) |
| Held for approval | "The owner will confirm in a moment" |
| Permission denied | "We could not confirm your table. Please ask the owner." |

**Permission message** shown before the phone's own location prompt, in one short screen:
"To order, we need to check that you are at the restaurant. We use your location once and do not save it. **[Continue]**". If the phone then refuses, the screen offers one button, "Ask the owner", and a small "How to turn on location" help.

Other customer rules:
- No sign-in, no code, no account. An optional first name field sits on the basket screen ("Your name, so friends see who added what"); the default is "Guest 1", "Guest 2" and so on.
- At most **two taps** from the menu to "Send to kitchen": Add items, then Send.
- Buttons are at least 48 px high; fonts follow the phone's text size.

---

## 9. Staff flows

### 9.1 Tables screen (owner)

One screen with one big card per table. The card colour says what to do:

| Card | Meaning | Owner action |
|---|---|---|
| Grey | Empty | none |
| Green | Ordering (shows number of people and the captain's name) | none |
| Orange | **Needs you**: an OK or No request, or a held large order | **OK** or **No**, one tap each |
| Blue | Bill asked for | Take payment, close table |
| Small badge "To serve" | Items are Ready | **Serve all** |

Other actions: **Nobody at this table?** (visible 2 minutes after a new table's first order, section 7.5), **Reset table** (everyone checks in again), **Close table** (after payment), **Close unpaid** (reason required; writes the tab off), **Move table**, **Assign captain**. Tables open longer than the threshold (default 4 hours) are highlighted (T12).

### 9.2 Station screens (kitchen, bar)

A queue with three columns: **New**, **Preparing**, **Ready**. A ticket is one table, showing only that station's lines, with notes. One big button per ticket moves it forward: **Start**, then **Ready**. Other actions: Cancel line (with a reason), Mark sold out. A second tab shows the **combined prep list** (section 13). The owner has an "All" view with both stations side by side and a **To serve** list across tables.

A restaurant with `separate_bar` off has only the kitchen screen, and it receives every line.

### 9.3 Owner settings page

One short page. Every setting has one line of help text and a safe default:

| Setting | Choices | Default |
|---|---|---|
| Customer ordering | On / Off. Cannot be turned on before the location is set | Off |
| **This is my restaurant's location** | A button: "Stand in your restaurant and tap here" | not set |
| Area around the restaurant | Small (60 m) / Normal (150 m) / Large (300 m) | Normal |
| Restaurant Wi-Fi (optional) | A button: "Add the Wi-Fi I am on now" | none |
| Who places the order for a table | The first person at the table / Anyone at the table | The first person |
| If someone's location cannot be confirmed | Ask me / Do not allow | Ask me |
| Separate bar | On / Off, then "Which categories does the bar make?" | Off |
| Combine orders for the kitchen | Off / 5 / 10 / 15 minutes | 5 minutes |
| Pause customer ordering | One big switch | Off |
| Advanced (hidden) | idle time, large-order size, owner reminder times | proposed defaults |

### 9.4 Menu setup additions

- Each category gets a **Station** dropdown (Kitchen or Bar). New categories default from the template type (beverage templates default to Bar, only if separate bar is on).
- Each item has an optional **Station override** (for example Irish coffee, ice cream).
- The availability toggle is renamed **Sold out / Available** (today it says Unavailable).

### 9.5 Rules for the staff screens (busy, not technical)

The staff screens must remove work, not add it. These are requirements, not suggestions:

1. **One obvious action per card.** Every ticket and table card has one primary button, large (at least 56 px high on kitchen and bar screens, 48 px elsewhere). No menus deeper than one level.
2. **Three colours for status, used everywhere:** grey nothing to do, green fine, orange needs you. No other colour carries meaning.
3. **Sorted by age.** The oldest waiting item is always first; nothing jumps around under the finger. New items appear at the end of their column with a short highlight.
4. **Undo instead of "Are you sure".** Actions apply at once and show an Undo for 5 seconds. Confirmations are only for destructive steps (close unpaid, cancel a started line).
5. **Sound, vibration and push, plus an alarm that repeats until acknowledged.** A new order, an OK request and a bill request each have a different sound. If nobody taps within 60 seconds the alarm repeats, so a missed notification is not lost. A visible badge counts unacknowledged items.
6. **Always on.** The staff screen can be installed on the phone's home screen, keeps the screen awake while open, and shows a clear banner when the connection drops and when it returns. Missed items are reloaded on reconnect.
7. **Short words and icons.** No acronyms. The same words as the customer sees ("Sent", "Preparing", "Ready", "Served").
8. **Never block service.** If the live connection fails, the screen falls back to refreshing every 10 seconds rather than showing an error.
9. **Measure it.** Time from order to the first tap, and number of taps per order, are tracked in the pilot (sections 19 and 20) and must not get worse than the current flow.

### 9.6 Getting owners started

- A **three-step setup**: (1) set the location, (2) choose whether there is a separate bar, (3) test. Everything else keeps its default.
- A **practice table**: a "Try it" button creates a pretend table and a pretend order labelled TEST. It goes to the kitchen and bar screens so the owner and staff can rehearse the whole flow, and it is never billed or counted in reports.
- A **one-page printed guide** for the counter and the kitchen, with the three colours and the three buttons.
- A walkthrough of 10 minutes per restaurant at the pilot.

---

## 10. Staff notifications (push, sound, alarm)

Decision D14 (answered): sound and push notifications, with a smooth experience.

| Channel | How it works | Limits |
|---|---|---|
| **Sound and vibration in the open app** | Plays when an event arrives; needs one tap after the page loads (the existing code already handles that). | Works only while the page is open |
| **Push notification** | Standard web push through a service worker, sent from the server. Each staff device subscribes once. | iPhones and iPads need iOS 16.4 or later **and** the app added to the Home Screen; Android phones work in the browser. The device's battery saver may delay or drop pushes; push is "best effort" |
| **Alarm until acknowledged** | An unacknowledged order or request repeats its sound every 60 seconds and keeps its badge until someone taps it. | Needs the page open; push covers the closed phone |
| **Screen kept awake** | The screen stays on while the staff screen is open. | Supported on current Android and recent iPhones |

Who is notified of what:

| Event | Notified |
|---|---|
| New lines for kitchen or bar | that station (and the owner's "All" view) |
| New combined batch | that station |
| OK or No request, held large order | owner |
| Bill asked for | owner |
| Items Ready | owner ("To serve") |
| A table's first order | owner (silent badge with the undo, section 7.5) |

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
- Toggling sold out also calls the existing menu-cache invalidation so the cached page refreshes promptly.
- **The server check at submission is the real guard.** The live endpoint only makes the screen honest.

### 11.3 Basket race

If an item sells out while it is in the basket: the submission fails with a 409 listing the sold-out lines, the basket marks them, and the captain sends the rest. If the item sells out **after** the order was accepted (kitchen ran out): the kitchen cancels that line with a reason (8.2).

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

Batch close raises a sound and a push notification on the station screen (section 10). The decision "who wins" for closing a batch is made **in the database** (`UPDATE ... WHERE status = 'open' AND closes_at <= now() RETURNING id`), so two server instances can never notify twice, and no timer lives only in memory.

### 13.6 Interaction with stations

Batches are per station. A bar batch and a kitchen batch from the same minute are separate.

---

## 14. Data model, API and realtime

All SQL below is a **sketch** to make the plan concrete. Final names and constraints are decided in the implementing PRs. New files continue the numbering in `db/local/` (next is 013).

### 14.1 Settings and menu

```sql
-- 013_business_settings.sql
CREATE TABLE public.business_settings (
  business_id uuid PRIMARY KEY REFERENCES public.business_information(id) ON DELETE CASCADE,
  customer_ordering_enabled boolean NOT NULL DEFAULT false,
  ordering_paused boolean NOT NULL DEFAULT false,
  location_lat numeric(9,6),
  location_lng numeric(9,6),
  location_radius_m integer NOT NULL DEFAULT 150 CHECK (location_radius_m BETWEEN 30 AND 1000),
  wifi_public_ips text[] NOT NULL DEFAULT '{}',
  unconfirmed_location_policy text NOT NULL DEFAULT 'ask_owner'
    CHECK (unconfirmed_location_policy IN ('ask_owner','block')),
  who_can_send text NOT NULL DEFAULT 'captain' CHECK (who_can_send IN ('captain','anyone')),
  ask_owner_on_first_order boolean NOT NULL DEFAULT false,
  session_idle_minutes integer NOT NULL DEFAULT 120,
  empty_session_minutes integer NOT NULL DEFAULT 10,
  large_order_lines integer NOT NULL DEFAULT 15,
  separate_bar boolean NOT NULL DEFAULT false,
  batch_window_minutes integer NOT NULL DEFAULT 5,        -- 0 = off
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ordering_needs_location CHECK
    (NOT customer_ordering_enabled OR (location_lat IS NOT NULL AND location_lng IS NOT NULL))
);
-- The migration also inserts one default row for every existing business; the business setup flow
-- inserts one for each new business. Code treats a missing row as "all defaults".

-- 014_menu_stations.sql
ALTER TABLE public.menu_categories
  ADD COLUMN station text NOT NULL DEFAULT 'kitchen' CHECK (station IN ('kitchen','bar'));
ALTER TABLE public.menu_items
  ADD COLUMN station text CHECK (station IN ('kitchen','bar'));   -- null = use the category
```

The database refuses to turn customer ordering on until the location is set (`ordering_needs_location`).

### 14.2 Order lines move into a table (decision D7, recommended)

Today lines are a JSON array (F3) updated by read, change, write (F11). With customers and three kinds of staff changing the same order at once, that loses updates, and per-station and per-batch queries on JSON are awkward.

Proposal: a real `order_items` table, one row per line, plus `order_submissions`.

```sql
-- 015_order_items.sql
CREATE TABLE public.order_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  order_id uuid REFERENCES public.orders(id),          -- null until accepted
  session_id uuid,                                      -- null for owner-placed
  device_id uuid,
  source text NOT NULL CHECK (source IN ('staff','customer')),
  status text NOT NULL CHECK (status IN ('held','accepted','rejected','cancelled')),
  client_request_id text,
  is_test boolean NOT NULL DEFAULT false,               -- practice table orders
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by uuid REFERENCES public.users(id),
  UNIQUE (device_id, client_request_id)
);

CREATE TABLE public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),         -- replaces line_id
  order_id uuid REFERENCES public.orders(id) ON DELETE CASCADE,
  submission_id uuid NOT NULL REFERENCES public.order_submissions(id),
  menu_item_id uuid NOT NULL, size_id uuid NOT NULL,
  item_name text NOT NULL, size_name text NOT NULL,       -- snapshots, as today
  unit_price numeric NOT NULL, quantity integer NOT NULL CHECK (quantity > 0),
  subtotal numeric NOT NULL,
  station text NOT NULL CHECK (station IN ('kitchen','bar')),
  note text,
  added_by_name text,                                     -- "Karma", shown on the table's basket
  status text NOT NULL CHECK (status IN
    ('held','pending','preparing','ready','served','cancelled')),
  batch_id uuid,
  placed_at timestamptz NOT NULL DEFAULT now(),
  preparing_started_at timestamptz, ready_at timestamptz,
  served_at timestamptz, cancelled_at timestamptz,
  cancelled_by uuid, cancel_reason text
);
CREATE INDEX order_items_station_status_idx ON public.order_items (station, status);
CREATE INDEX order_items_order_idx ON public.order_items (order_id);
```

`held` means "waiting for the owner's OK": such lines are not visible to the kitchen and are not in the bill.

What it buys: per-line row locking (no lost updates), cheap station and batch queries, `ready_at` and cancel history, and room for per-line notes and per-line cancellation reasons.

What it costs: the roughly 10 files that read the line shape (F16) change; receipts and payment maths must be re-checked; the cutover import converts existing JSON lines into rows (the importer already runs once, so this is the cheapest moment); in-flight open orders at the cutover must be zero (the runbook already asks for a write freeze).

**Fallback if rejected:** keep JSON, add `SELECT ... FOR UPDATE` on the order row inside a transaction for every line change, and add `station`, `note`, `ready_at`, `batch_id` to each JSON line. It works but station and batch queries stay awkward and every line change rewrites the whole order.

`orders` keeps being the tab (one open per table, unique index stays). Totals are computed server-side from accepted, non-cancelled lines using the rates read from `business_information`.

### 14.3 Sessions, devices, basket, audit, batches

```sql
-- 016_table_sessions.sql
CREATE TABLE public.table_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  table_id uuid NOT NULL REFERENCES public.restaurant_tables(id),
  status text NOT NULL CHECK (status IN ('open','closed')),
  captain_device_id uuid,
  captain_request_device_id uuid,                  -- a guest asking for the role
  captain_request_at timestamptz,                  -- after 30 seconds without an answer the role passes
  bill_requested_at timestamptz,
  first_sent_at timestamptz,
  is_test boolean NOT NULL DEFAULT false,          -- practice table
  opened_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),   -- idle expiry is computed from this and the setting
  closed_at timestamptz,
  close_reason text CHECK (close_reason IN
    ('paid','owner_closed','idle','empty_timeout','table_replaced','unpaid_walkout','nobody_there')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX table_sessions_one_open_per_table
  ON public.table_sessions (table_id) WHERE status = 'open';

CREATE TABLE public.table_session_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.table_sessions(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('captain','guest','pending','removed')),
  nickname text,                                   -- optional, "Guest 2" by default
  verified_by text CHECK (verified_by IN ('location','wifi','owner')),
  location_result text CHECK (location_result IN ('inside','outside','unknown')),  -- no coordinates
  distance_bucket text,                            -- '0-50', '50-150', '150-300', 'over-300'
  joined_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.basket_items (                 -- the shared, unsent list
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.table_sessions(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.table_session_devices(id) ON DELETE CASCADE,
  menu_item_id uuid NOT NULL, size_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.table_session_events (        -- audit
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL, session_id uuid, actor_user_id uuid, device_id uuid,
  kind text NOT NULL,   -- checked_in, joined, captain_changed, removed, sent, held, ok, no, undone, closed, reset ...
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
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

The "one browser at one table" check reads `table_session_devices` joined to open sessions by `token_hash`. Idle expiry is computed on read (`now() > last_activity_at + idle minutes`), so changing the setting takes effect at once and no timer is needed.

### 14.4 Roles, rate limits, write-off, push

```sql
-- 018_roles.sql
-- The waiter role is kept (decision D17); the role check only gains 'bar':
ALTER TABLE public.user_profiles DROP CONSTRAINT user_profiles_role_check;
ALTER TABLE public.user_profiles ADD CONSTRAINT user_profiles_role_check
  CHECK (role IN ('super-admin','restaurant-owner','waiter','kitchen','bar'));

-- 019_rate_limit_kinds.sql   (extends the CHECK in 010_auth_attempts.sql)
-- add: 'table_checkin_ip', 'customer_send_device'

-- 020_order_write_off.sql   (lets the owner clear an unpaid tab so the next party can order, section 7.4)
-- orders.payment_status: ('pending','completed')  ->  ('pending','completed','written_off')
-- plus written_off_at, written_off_by, write_off_reason on orders

-- 021_push_subscriptions.sql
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

(Constraint names above are placeholders; the real names must be read from the database before writing each migration. `written_off` orders are excluded from revenue, receipts and payment history, and shown separately in reports. The seed and the importer need the new value in their checks.)

Push needs three new server settings (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`), a small service worker, a library such as `web-push`, and HTTPS (already required for location).

### 14.5 Customer endpoints (all authenticate themselves, F15)

| Endpoint | Purpose |
|---|---|
| `POST /api/t/[token]/checkin` | Check in: body has the optional position and accuracy; returns the role (captain, guest, waiting for owner, refused) and the table state. Rate limited by IP. |
| `GET  /api/table-session` | State: role, who is captain, the shared basket, the table's lines and statuses. |
| `PUT  /api/table-session/basket` | Add, change or remove basket lines. Any checked-in device; a guest may change only their own lines, the captain any. |
| `POST /api/table-session/send` | Place the order (captain, or anyone if the setting says so). Includes a fresh position and `client_request_id`. Atomic. |
| `POST /api/table-session/captain/request` and `.../respond` | A guest asks for the role; the captain allows or declines; after 30 seconds the server passes the role. |
| `POST /api/table-session/guests/[id]/remove` | Captain removes a guest. |
| `POST /api/table-session/lines/[id]/cancel` | Cancel a line while it is still Sent. |
| `POST /api/table-session/bill` | Ask for the bill, or withdraw the request. |
| `GET  /api/table-session/stream` | SSE for this session only (its own table's basket, lines and roles). |
| `GET  /api/t/[token]/availability` | Sold-out item ids. Public, uncached, tiny. |

Owner actions are server actions in the existing style (return `{ success, data?, error? }`): OK or No on a request, undo "Nobody at this table", reset, close (paid or unpaid), assign captain, set location, add Wi-Fi, set sold out or available, set station status, serve, close batch, update settings, create practice table.

### 14.6 Realtime

- The order trigger from `005_order_notify.sql` is extended (ids only) to fire for `order_items`, `table_sessions`, `basket_items` and `table_session_devices`.
- Staff SSE gets an optional `station` filter and a `sessions` channel; the owner gets all.
- The **customer** SSE is new and scoped by the session cookie to that table's basket, lines and roles. It never carries other tables' data.
- Missed events are covered by refetch on reconnect (as today). Customer screens also refetch every 30 seconds while visible.
- All of this needs the single long-lived Node process we already require; with more than one instance the `LISTEN` fan-out is per process, so batch decisions, captain handover and expiry are made in SQL (principle 11).

### 14.7 Files that will change (approximate)

`db/local/*` (new migrations and seed), `proxy.ts` (roles), `lib/actions/order/actions.ts` (split into a shared order service used by the owner and by customers), `lib/actions/payment/actions.ts`, `lib/actions/analytics/actions.ts`, `lib/actions/employee/actions.ts` and employee screens (roles), `lib/types/order.ts`, `components/order/*` (status dropdown, summary, payment dialog), `app/t/[token]/*` (basket, check-in, status UI), `app/owner-dashboard/*` (tables, kitchen, bar, settings, practice table), `components/menu-setup/*` (station, sold out), `lib/realtime/*`, new `lib/table-session/*`, `lib/location/*`, `lib/push/*`, `app/api/table-session/*`, a service worker and web manifest for the staff screens, the cleanup endpoint (prune sessions, devices, events, subscriptions).

---

## 15. Edge cases and flaws register

Each row is a case we must handle or consciously accept.

### Sessions, check-in and the captain

| ID | Case | Handling |
|---|---|---|
| E1 | A customer clears cookies or switches browser mid-meal | Checks in again by location and joins as a guest; if they were captain, the 30-second handover returns the role |
| E2 | The captain's phone dies and the group continues | Another person taps "I'll place the order"; the role passes in at most 30 seconds |
| E3 | Two parties share one long table or bar | One session and one tab per table; use separate table numbers for separate parties |
| E4 | The captain leaves the restaurant but the table stays open | Location is checked at every send, so a phone that left cannot send; a guest takes over |
| E5 | The owner forgets to close a table | Idle lock stops ordering after 2 hours; the bill stays open; long-open tables are highlighted |
| E6 | Customers leave without paying | The owner closes with reason "walked out" and writes the tab off (E51); it is reported as a loss, not as revenue |
| E7 | A customer pays, then wants dessert | Payment closes the session; guests tap Add and check in again by location; no owner action |
| E8 | The owner moves the table (`switchOrderTable`) | Session and devices follow the tab; the header shows the new number |
| E9 | The QR is replaced or the table is archived during a session | Session closes (`table_replaced`); the tab stays |
| E10 | Location is unavailable (GPS off, deep indoors, no signal) | Goes to the owner as OK or No (default) or is refused (setting); the screen explains in one line how to turn location on |
| E11 | Clocks and time zones | All expiry and window logic uses server time; the Bhutan time zone is used only for display and reports |
| E12 | Ordering paused or feature off | Banner; the menu still works; the owner can still order |
| E13 | The legacy `/menu/<business>/<table>` link | Shows the menu only; ordering never works there |
| E14 | Same phone, two tabs of the same browser | One cookie; one device; request ids prevent duplicates |
| E15 | Server restarts | No in-memory state; sessions, expiry, handover and batches come from the database |
| E51 | An earlier party left an unpaid tab and the next party sits down | Before a session can open, the owner pays the old tab, writes it off, or deliberately continues it (7.4); otherwise the new party would silently add to the old bill |
| E52 | Payment is recorded while a submission is still waiting for the owner's OK | The waiting submission is rejected together with the session and the customer is told |
| E53 | A customer scanned the neighbouring table's sticker | The confirm screen names the table in large type; the owner sees the table number; "move table" exists (E8) |
| E54 | A prankster checks in first at an empty table and becomes captain | The session closes after 10 minutes with nothing sent; a guest can take the role in 30 seconds; the owner can reset (T17) |
| E55 | The same phone opens the link in another browser or an in-app browser (camera scanner, WhatsApp) | Treated as a new person; harmless duplicates; cannot send unless it becomes captain; "one table per browser" can be bypassed (T18) |
| E56 | Guests add items but the captain never sends | Guests see "Pema is placing the order" and can nudge or ask for the role; the owner sees "Table 5 has items waiting" after 5 minutes; the basket ends with the session |
| E57 | Two guests ask to be captain at the same moment | The server keeps exactly one captain; the first accepted request wins; the other sees the new role at once |
| E58 | The captain removes a guest by mistake | That browser is blocked for the session; the owner resets the table to let everyone check in again |
| E59 | The restaurant location was set wrongly or the restaurant moves | The owner sets it again; takes effect at the next check-in and send |
| E60 | Multi-storey building or shared courtyard | Location cannot tell floors apart; accepted; the captain rule and the owner's undo remain |
| E61 | Guests sitting on a terrace at the edge of the radius | The "Large" area preset; the check allows for the phone's reported accuracy |
| E62 | The owner is away from the counter while a request waits | The customer sees "Please ask at the counter" after 3 minutes; the owner's alarm repeats; restaurants can choose "Do not allow" so nothing waits |
| E63 | The owner's phone is asleep or offline | Push covers a locked phone; the alarm repeats when the app is opened; a second owner device can be registered |

### Orders

| ID | Case | Handling |
|---|---|---|
| E16 | An item sells out while it is in the basket | 409 with the list of sold-out lines; the basket marks them; the rest can be sent |
| E17 | The price changes while it is in the basket | The confirm screen shows current prices; the server always uses current prices |
| E18 | An item or size is deleted from the menu | 409 with a clear message |
| E19 | Two phones act at the same time | One transaction per action; the unique open-order index and a row lock keep a single tab; guests' basket edits and the captain's send are serialised per session |
| E20 | Double tap or retry on Send | `client_request_id` is unique per device; the repeat returns the first result |
| E21 | Huge orders | Caps (7.10); more than 15 lines wait for the owner's OK; bigger than 30 lines go through the owner |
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
| E30 | Bar is on but nobody is logged in at the bar | Lines show in the owner view with a warning after 5 minutes |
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
| E39 | Kitchen screen closed when a batch ends | Push covers a closed app; the alarm repeats when the app is opened; the owner's "All" view also shows it |
| E40 | Partly ready batch (5 of 7) | Per-line actions; no automatic allocation |
| E41 | Very quiet period | The batch holds one order; the ticket already showed it immediately |
| E42 | Two server instances | The database statement that closes a batch returns the row to only one of them |
| E43 | Differing notes on the same dish | Counted as separate rows in the prep list |

### Accounts and operations

| ID | Case | Handling |
|---|---|---|
| E44 | Existing waiter accounts | Kept and unchanged (D17), including in the cutover import; waiters use the same shared order service, so they also respect sold out and server-side rates |
| E45 | A restaurant with only an owner and a kitchen | The owner handles OK requests and serving; no extra role is needed |
| E46 | A shared kitchen tablet stays logged in | Staff sessions last 7 days; the screen reconnects after a drop and shows a banner |
| E47 | Analytics | Add bar versus kitchen split and customer versus owner source; written-off tabs and cancelled lines shown separately; peak hours unchanged |
| E48 | Data retention | Sessions, devices and baskets pruned after 30 days, audit events after 1 year, by the existing cleanup endpoint |
| E49 | Existing open orders at the cutover | The runbook's write freeze means none; the importer converts JSON lines to rows |
| E50 | Existing weakness: client-supplied rates, no lock on line updates | Fixed as part of phases 1 and 3, not left for later |
| E64 | Practice orders reaching reports or bills | Practice sessions and submissions carry `is_test`; every report, receipt and bill query excludes them; a test checks it |

---

## 16. Delivery plan

Each phase is one or more small PRs into `development`, each reviewable on its own. The feature stays **off by default** (`customer_ordering_enabled = false`) until the last phases and a pilot.

| Phase | Content | Depends on | Rough size |
|---|---|---|---|
| **0** | This plan reviewed; open decisions answered | none | review time |
| **1. Sold out** | "Sold out" label and wording; server check at submission (owner path too); live availability endpoint; read tax rates on the server | none | 1 to 2 days |
| **2. Roles** | add `bar` role; keep `waiter` unchanged (D17); role matrix in section 5; proxy and screens | none | 1 day |
| **3. Order lines and service** | `order_items` and `order_submissions`; shared order service; row locking; per-line notes; importer change | 0 | 3 to 4 days |
| **4. Stations** | `business_settings`; category and item station; line tagging; station screens; owner "All" view and "To serve" list; kitchen and bar sold-out toggle | 2, 3 | 3 days |
| **5. Check-in, sessions, basket and captain** | restaurant location setup; location check at check-in and send; sessions, devices, basket; captain rules and handover; owner OK exceptions and "Nobody at this table"; unpaid-tab write-off; kill switches; expiry and cleanup | 2, 3 | 5 to 6 days |
| **6. Customer ordering** | public endpoints; basket and status UI in plain words; customer live stream; behind the flag | 3, 4, 5 | 5 days |
| **7. Consolidation** | batches; prep list view; bulk actions; notifications | 4 | 3 days |
| **8. Staff app experience** | push notifications; installable app; screen kept awake; alarm until acknowledged; practice table; setup wizard; printable guide | 5 | 4 days |
| **9. Polish** | analytics split; accessibility; docs | 6, 7, 8 | 2 days |

Rough total: **4 to 5 weeks** of focused work for one developer, mostly phases 3, 5, 6 and 8. This is an estimate to be corrected by whoever builds it.

Order of work: phases 1, 2 and 3 can run in parallel (they touch different files), then 4 and 5 in parallel, then 6, 7 and 8 in parallel, then 9. Phase 3 should land before the production cutover; phases 1 and 2 are small enough to land before or after it.

### Acceptance criteria (summary)

- **1:** a sold-out item cannot be ordered by any path; the customer sees "Sold out" within 30 seconds of the toggle; staff ordering respects it.
- **2:** the `bar` role exists and the waiter role behaves exactly as before; each role can do exactly what the matrix in section 5 says and nothing else (tested).
- **3:** two simultaneous updates to one order never lose a change (tested with parallel requests); receipts and payments give the same totals as before for existing orders.
- **4:** with the bar off, every line goes to the kitchen; with it on, drinks go to the bar; each screen shows only its lines.
- **5:** a phone far from the restaurant cannot check in or send; a phone that left after checking in cannot send; only the captain sends; handover works in at most 30 seconds; idle expiry never completes a bill; payment and QR replacement close the session.
- **6:** every security test in section 19 passes; a full order from scan to served works on a phone in two taps from the menu.
- **7:** counts in the prep list match the tickets exactly; a batch notifies once, also with two server instances.
- **8:** an unacknowledged new order alarms again within 60 seconds; the owner can complete the practice order using only the printed guide.

### Rollout

1. Merge phases behind the flag; seed data covers a bar user and a practice table.
2. **Pilot** with one restaurant for one week; the owner sets the location and runs the practice table first; a 10-minute walkthrough for owner, kitchen and bar.
3. Review the audit table, rate-limit events and "Nobody at this table" uses after the pilot; tune the radius and limits.
4. Offer it to other restaurants one by one. Old Factory and The Basement keep today's behaviour until their owners choose.
5. Cutover coordination: the Postgres cutover (Hemanthlepcha) happens with or before these migrations; the importer must default every new column, convert lines (14.2); waiter accounts are imported unchanged (D17).

---

## 17. Decisions

"Answered" items come from the owner's walkthrough on 2026-11-14 (Appendix C). The rest have a recommendation, so a plain "agreed" is a valid answer.

| ID | Question | Status and answer | Who decides |
|---|---|---|---|
| **D1** | How does a table start ordering? | **Answered.** Automatic check-in by location; no routine staff approval; the owner is asked only in exceptions and has a one-tap undo (sections 7.2 to 7.5) | Owner |
| **D2** | Who approves and closes tables? | **Answered.** The owner only; no cashier role (section 5) | Owner |
| **D3** | Who marks items served? | **Answered.** Kitchen and bar mark Ready, the owner marks Served (one button for all Ready items of a table); customers never mark anything | Owner |
| D4 | Join code for extra devices | **Dropped.** Replaced by the captain rule and the location check | none |
| **D5** | Consolidation: notify only, or hold orders | **Answered.** Never delay; combined view and notification only | Owner |
| **D6** | Batch window | **Answered.** Rolling window, 5 minutes (settable to off, 10, 15) | Owner |
| D7 | Normalize order lines into a table before the cutover | Proposed: yes (14.2) | Hemanthlepcha |
| **D8** | Idle limit | **Answered.** **2 hours** with an open, unpaid tab and no new orders locks ordering until guests check in again (automatic by location). It never closes the tab or completes the bill. It is a safety net for forgotten tables, and the limit is a setting | Owner |
| **D9** | Customer cancel window | **Answered.** Until the kitchen starts the line | Owner |
| **D10** | Sold-out behaviour | **Answered.** Shown as Sold out until the owner sets it back; no automatic reset. Proposed addition to confirm: kitchen and bar may mark an item sold out; only the owner resets it | Owner |
| D11 | Block ordering outside opening hours | **Dropped.** The location check covers it | none |
| **D12** | Show the customer a total | **Answered.** Yes | Owner |
| D13 | Per-line notes | Proposed: yes | Hemanthlepcha |
| **D14** | Staff notifications | **Answered.** Sound and push notifications, and an interface that adds no burden (sections 9.5, 9.6, 10) | Owner |
| **D15** | Who places the order for a table | **Answered.** The first person at the table (the "captain"); a setting allows "anyone at the table" | Owner |
| D16 | When a phone's location cannot be confirmed | Proposed: ask the owner (OK or No); a setting can refuse instead. Needs confirming | Owner |
| **D17** | Existing waiter accounts | **Answered (2026-11-14).** Keep the waiter role; do not remove it. It stays optional and unchanged (section 5) | Owner |
| **D18** | Restaurant Wi-Fi | **Answered.** Optional extra only; many restaurants have none or guests do not use it, so nothing depends on it | Owner |

---

## 18. Alternatives considered

| Alternative | Why not (for now) |
|---|---|
| **Staff approve every table or every first order** | Safe, but it adds work for every table at the busiest moment; the whole point is less staff work. Kept only as the optional setting "Ask me before the first order of every table". |
| **A join code for extra phones** | Friction for every group and a typing step for non-technical guests. Replaced by the shared basket where only the captain sends. |
| **Everyone orders for themselves with no shared basket** | A stranger's order would go straight to the kitchen, and the group cannot see the whole order. |
| **Anyone at the table can send** | Simpler, but a stranger in the building could send items. Kept as a setting for restaurants that prefer it. |
| **Restaurant Wi-Fi as the main check** | Many restaurants have none, and guests who only come to eat do not join. Kept as an optional extra. |
| **Recognising the phone itself** | Not possible in a browser: a cookie identifies a browser, and a second browser or a private window looks like a new person. The design tolerates this instead (section 7.7). |
| **SMS or phone OTP** | Cost, delay, and it collects personal data we do not want. |
| **A rotating QR on a table tablet, or NFC tags with a one-time link per tap** | Hardware cost and upkeep. A good future upgrade for high-risk venues: a one-time link would make a forwarded link useless. |
| **A printed static PIN on the table** | Same weakness as the QR: anyone who sat there once knows it. |
| **Keep order lines as JSON with locking** | Works as a fallback (14.2) but leaves slow, awkward station and batch queries and whole-order rewrites. |
| **Separate orders per station** | Breaks the one-tab-per-table rule and complicates payment and receipts. Lines tagged by station give the same routing without that. |
| **Hold orders until the window ends** | Delays food for customers; the kitchen gets the combined view without holding. |

---

## 19. Testing strategy

**Unit and integration tests** (the repo has Vitest; database-touching tests use the Docker dev database, not mocks, because the important rules live in SQL: unique indexes, row locks, expiry queries, captain handover):

- station tagging: every combination of `separate_bar`, category station, item override;
- session lifecycle and expiry: every transition in 7.4, idle expiry, the empty timeout, the "closing never completes the bill" rule;
- location: distance and accuracy cases at the edge of the radius, missing position, very poor accuracy, Wi-Fi match;
- captain: first check-in, handover with and without an answer, two simultaneous requests, remove guest;
- limits: each cap in 7.10 returns the right error;
- consolidation counts: prep list equals ticket totals, notes keep rows apart, cancelled lines excluded, batch closes once under concurrent callers;
- totals: the customer total, bill and receipt agree.

**Security tests** (each must pass before the feature leaves the flag):

| ID | Attempt | Expected |
|---|---|---|
| S1 | Order with no cookie | 401 |
| S2 | Order with a cookie from a closed session | 401 |
| S3 | Order with an idle-expired session | 401, and the session is marked closed |
| S4 | Table 5's cookie, body names table 6 or another business | The body is ignored; the order lands on table 5 only |
| S5 | Prices, tax rate or station sent in the body | Ignored; server values used |
| S6 | Sold-out item in a submission | 409, nothing saved |
| S7 | Same `client_request_id` twice | One order |
| S8 | A guest calls Place order | 403 |
| S9 | A removed device keeps using its cookie | 401 |
| S10 | The legacy `/menu/<business>/<table>` link tries to order | No endpoint works without a session |
| S11 | Note or name with markup | Stored and shown as text |
| S12 | Customer stream asks for another table | Only its own table's events |
| S13 | Spam beyond caps | 429 and no new rows |
| S14 | Kitchen or bar calls an action outside the matrix | 403 |
| S15 | Check-in with a position far from the restaurant | Refused |
| S16 | Place order after the phone has left the restaurant (a far position at send time) | Refused |
| S17 | Position unknown | A request to the owner; nothing reaches the kitchen until OK |
| S18 | Two guests ask to be captain at once; the captain does not answer | One captain at all times; the role passes after 30 seconds |
| S19 | The same person checks in from a second browser | A new device that can join as a guest and cannot send |
| S20 | An order above the large-order limit | Held; invisible to the kitchen until the owner says OK |
| S21 | The owner taps "Nobody at this table" | Order cancelled, session closed, that browser blocked for the day |
| S22 | Inspect the database after check-ins | No coordinates stored anywhere, only the result and distance bucket |
| S23 | A practice order | Absent from reports, receipts and bills |

**Manual QA script** on the seeded dev data: scan, check in, second phone joins, items added from both, captain sends, kitchen and bar progress, sold-out toggle live, owner serves all, bill, pay, re-scan after close, idle lock by shortening the setting, a far position faked in the browser's developer tools, a refused permission. The seed gains a `bar` user and a practice table.

**Load check:** a small script with 30 tables sending orders every 20 seconds for 10 minutes against one server instance; watch response times, stream delivery delay and database connections (the pool is 10).

**Usability check** in the pilot: the owner and one kitchen staff member complete the practice order with only the printed guide; a customer unfamiliar with the system orders in under a minute.

---

## 20. Risks and success measures

| Risk | Mitigation |
|---|---|
| Scope is large | Phased PRs, each useful alone; flag off by default |
| Normalizing lines touches payments and receipts | Same-totals tests on existing orders; do it before the cutover when there is no live data |
| Location is refused or inaccurate for many customers | Plain permission message; accuracy-aware check; generous radius preset; "ask the owner" fallback; optional Wi-Fi; measured in the pilot |
| The owner is too busy to answer requests | Requests are rare by design (only exceptions); repeating alarm; "Do not allow" setting so nothing waits |
| A fake captain at an empty table | 10-minute empty timeout, 30-second handover, "Nobody at this table" |
| Push notifications do not arrive on some phones | The open app with sound and the repeating alarm is the main channel; push is the backup; iPhones need the app on the Home Screen |
| One long-lived Node process is a single point of failure | Already the deployment model; expiry, handover and batches live in the database so a restart loses nothing |
| Owners and staff find it hard to use | Section 9.5 rules, practice table, 10-minute walkthrough, printed guide, usability check in the pilot |
| Owners disagree on routing defaults | Per-category and per-item settings; one-time setup prompt |
| Realtime misses an event | Refetch on reconnect and every 30 seconds |

Success measures (compared before and after in the pilot restaurant): time from order to the first tap on the station screen; taps per order for the owner and the kitchen; number of orders the owner typed by hand; number of orders cancelled or undone ("Nobody at this table"); customer complaints about a wrong table or wrong order; share of check-ins that needed the owner; share of customers who refused location; kitchen screen response time.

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
| 1 Customer self-service ordering | sections 7, 8, 14.5; phases 3, 5, 6 of section 16 |
| 2 Sold-out labels | section 11; phase 1 (and 4 for the kitchen toggle) |
| 3 Bulk consolidation | section 13; phase 7 |
| 4 Kitchen and bar split | section 12; phases 2 and 4 |
| Concern 1 old scans | T1; sections 7.2, 7.4 |
| Concern 2 remote use of the URL | T2, T3; sections 7.2, 7.3 |
| Concern 3 orders from outside the table | T3, T5, T17; sections 7.2 to 7.5, 7.10 |
| Staff approval or verification | replaced by the location check plus owner OK in exceptions (7.5), D1, D16 |
| Staff can close or reset a session | 7.4, 7.5, 9.1 |
| Expiry time per table | 7.4 (idle and empty timeouts) |
| No waiter needed | section 5 (the role is kept as optional, but nothing depends on it); decisions D2, D3, D17 |
| Restaurants without a separate bar | `separate_bar` off sends all lines to the kitchen (12.1) |

## Appendix C. The owner's answers (2026-11-14)

| Topic | Answer, in the owner's words (summarised) | Effect on this plan |
|---|---|---|
| Staff approval | Customers should order directly; approving each table is extra work for staff; find a workaround | Replaced by check-in by location, the captain rule and owner OK only in exceptions (D1) |
| Remote link and other tables | Use geofencing or a location check; the other-table case must also be handled | Location checked at check-in and every send; captain rule makes a stranger's items harmless; undo (7.5) |
| Wi-Fi | Not all restaurants have Wi-Fi and guests may not join it | Wi-Fi is an optional extra (D18) |
| Groups | Everyone at a table can scan, view and add items; decide who makes the final order | Shared basket; one captain sends (D15); handover |
| Different browser | What if someone uses another browser on the same phone? | A cookie identifies a browser, not a phone; the design tolerates duplicates (7.7, T18) |
| Roles | The owner closes tables and handles bills; kitchen starts and completes; the owner marks served; customers must not mark anything | D2, D3; no cashier |
| Combining | Do not delay orders; combine within 5 minutes | D5, D6 |
| Idle meaning | "Idle" means ordered earlier but not yet paid | 7.4 wording |
| Opening hours | Not needed if geofencing is implemented | D11 dropped |
| Cancel | Yes until the kitchen starts it | D9 |
| Sold out | Show Sold out until the owner resets; no automatic reset | D10 |
| Total | Yes, show it | D12 |
| Notifications | Sound and push; the interface must be smooth because staff are very busy and not technical | D14, sections 9.5, 9.6, 10 |
| Ease of use | The captain flow is good but must be easy for customers and the owner | Sections 8.3, 9.5, 9.6 |

