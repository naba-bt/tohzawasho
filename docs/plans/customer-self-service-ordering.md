# Plan: customer self-service ordering, kitchen/bar routing, sold-out labels and bulk consolidation

Status: **proposal for review. This PR contains no code.**
Base: `development` at `ded9a62` (all line references below are to that commit).
Reviewer: Hemanthlepcha. Decisions that need an owner's or reviewer's answer are in section 16.

---

## 0. How to read this

| If you want to... | Read |
|---|---|
| Understand the whole idea in two minutes | section 1 |
| Check what the code does today | section 3 |
| Check the security design | sections 6 and 7 |
| See the customer and staff screens as flows | sections 8 and 9 |
| See the database and API changes | section 13 |
| See what can go wrong | section 14 |
| Decide what we build first | section 15 |
| Answer the open questions | section 16 |

**What I need from the review:** (a) is the session model in section 7 safe enough, (b) do you agree with normalizing order lines (section 13.2) before the cutover, (c) answers or objections to section 16, (d) anything missing from the threat model or the edge-case list.

---

## 1. Summary

Four requirements, one security concern.

1. **Customer self-service ordering.** Customers scan the table QR code, build a cart and send the order themselves. No waiter takes orders.
2. **Sold-out labels.** An unavailable item is shown to customers as **Sold out**, clearly, and cannot be ordered.
3. **Bulk consolidation.** Orders from different tables inside a time window are combined into one prep list, and the kitchen is notified of the combined batch.
4. **Kitchen and bar split.** Drinks go to the bar, food goes to the kitchen. Restaurants without a separate bar send everything to the kitchen.
5. **Security.** Only people currently seated at a table may order from it. An old scan, a shared link or a remote person must not be able to order.

The design in one paragraph: the public QR link only ever **shows the menu**. To **order**, a customer needs a live **table session**: a short-lived, server-side record for one table, bound to a random cookie on the customer's phone. A session is opened by staff, or by staff approving the first order (default), and ends when the table is paid, closed by staff, or expires. Each order is split into **lines**; each line is tagged **kitchen** or **bar** when it is placed, so each station only sees its own work. A **batch** groups the lines placed in a time window so the kitchen sees one combined prep list per window. Everything is **per-restaurant, configurable, and off by default**, so Old Factory and The Basement are not affected until the owner turns it on.

What this plan changes in the existing system:
- the `waiter` role goes away (it is used in 99 places in 22 files); a new `bar` role and a `cashier` role are added,
- order lines move from a JSON column into their own table (recommended, section 13.2),
- customers get public, cookie-authenticated endpoints; every one of them must authenticate itself, because `/api/*` bypasses the proxy.

---

## 2. Scope, assumptions, glossary

### In scope
Customer ordering through the QR code; table sessions; sold-out handling; kitchen/bar routing; bulk consolidation; the staff screens needed to run all of that; the role changes; the database changes; tests and a rollout plan.

### Not in scope (for now)
Online payment (payment stays at the counter, recorded by staff); delivery or take-away flows; kitchen printers; loyalty or customer accounts; multiple languages; set-menu or combo items that span stations; table reservations.

### Assumptions
- There is **no waiter user**. Staff are: owner, cashier (front desk, optional), kitchen, bar (optional).
- The production site is still on Supabase. All of this is built on `development` (plain Postgres). Nothing here reaches production before the cutover.
- Customers are anonymous. We collect no names, phone numbers or other personal data.
- The restaurant has at least one staff device (phone or tablet) open on the staff screens during service.

### Glossary

| Term | Meaning |
|---|---|
| **Table** | A physical table with a QR sticker. Row in `restaurant_tables`. |
| **Tab** | The open `orders` row of a table. Today at most one per table (unique index), completed by payment. |
| **Table session** | New. The period during which customers at a table may order. One live session per table. |
| **Device** | One customer phone inside a session, identified by a cookie. |
| **Submission** | One "Send order" press from one device. A submission adds lines to the table's tab. |
| **Line** | One item and size with a quantity, inside a tab. |
| **Station** | `kitchen` or `bar`. Where a line is prepared. |
| **Batch** | A group of lines placed in the same time window for the same station. |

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

Two of these are existing weaknesses that this feature would make worse, so they are part of the plan: **F8** (no availability check on the server) and **F11** (lost updates when two people change the same order).

---

## 4. Design principles

1. **The server never trusts the browser.** Prices, tax rates, business, table and station always come from the database or the session. The browser sends only item id, size id, quantity and a note.
2. **Viewing is public, ordering needs a live session.** The QR link and the legacy `/menu/<business>/<table>` link only ever show the menu.
3. **One tab per table stays.** Customers add lines to the table's open order. Bill splitting keeps working as it does today.
4. **Stations are views over lines, not separate orders.** One order, many lines, each line tagged with its station.
5. **Everything is configurable per restaurant and off by default.** A restaurant that changes nothing sees no change.
6. **Staff can always override.** Staff can still place and edit orders themselves (phone orders, guests without a phone).
7. **Fail closed.** If a check cannot be done (database error, unknown role), the answer is "no".
8. **No timers in memory.** Expiry and batch windows are decided from timestamps in the database, so a restart or a second server instance never loses or duplicates them.

---

## 5. Roles after the waiter is removed

Proposed roles: `restaurant-owner`, `cashier` (new; replaces `waiter`), `kitchen`, `bar` (new), `super-admin` (unchanged).

`cashier` is the front-desk person who opens and closes tables, approves first orders and records payments. It is optional: if a restaurant has none, the owner does these things, or the owner lets kitchen staff approve tables (decision D2).

| Action | Owner | Cashier | Kitchen | Bar |
|---|---|---|---|---|
| Open, approve or reject a table session | yes | yes | only if enabled (D2) | no |
| Close or reset a table session | yes | yes | no | no |
| Close a table that has not paid ("walked out") | yes | with reason | no | no |
| Set a line to preparing or ready | yes | no | kitchen lines | bar lines |
| Mark a line served | yes | yes | decision D3 | decision D3 |
| Cancel a line before it is preparing | yes | yes | own station, with reason | own station, with reason |
| Mark an item sold out or available | yes | yes | kitchen items | bar items |
| Place or edit an order for a table (staff ordering) | yes | yes | no | no |
| Record payment, print bill | yes | yes | no | no |
| Restaurant settings (modes, windows, stations) | yes | no | no | no |
| Staff accounts | yes | no | no | no |

**Migrating `waiter`.** Rename the role value to `cashier` in the database (`UPDATE ... SET role = 'cashier' WHERE role = 'waiter'`), change the labels in the employee screens, and replace the "served only" rule with the matrix above. Existing waiter accounts keep working as cashiers. In the cutover import the role value is mapped the same way. Alternative (decision D2): no cashier role at all.

Staff screens by role after the change: owner and cashier see Tables, Orders, Payments; kitchen sees only the kitchen queue; bar sees only the bar queue (the proxy rule in `proxy.ts` L142 to L185 is extended for `bar`).

---

## 6. Threat model

Assumption: the QR link is **not a secret**. It is printed, photographed and forwarded. Security must come from the session, not from hiding the link.

| ID | Threat | How it happens | Mitigation | Residual risk |
|---|---|---|---|---|
| T1 | **Old scan.** A customer scanned the table yesterday and orders again from home. | Phone still has the page or cookie. | Ordering needs a live session. The session is closed by payment, staff, idle expiry or maximum age. A closed session's cookie is useless. Re-opening the link shows the menu only. | None for ordering. |
| T2 | **Shared link.** A customer forwards the link; a remote person opens it. | Link has no secret. | The link only shows the menu. A new device cannot order until it is approved or joins with the table's join code (section 7.4). | A remote person who also gets the join code from someone seated. Social, not technical. |
| T3 | **Outsider joins an open table.** Someone at another table photographs table 5's QR and scans it while table 5 has an open session. | The link is public and the session is open. | Join code for extra devices (default on); the first device is notified when another joins and can remove it; staff can remove any device or reset the session (new code, old devices dropped); per-session order caps. | Someone who sees the join code on a host phone. Reset fixes it. |
| T4 | **Fake or swapped sticker.** Someone covers table 5's QR with a link to another site or another table. | Physical access. | Tokens are random (12 hex characters, so they cannot be guessed); the page header always shows restaurant name and table number so a wrong table is obvious; "Replace QR" already exists and now also drops live sessions; staff check stickers daily. | A sticker pointing to a different website cannot be prevented by software. |
| T5 | **Spam or bots.** A script submits many orders. | Public endpoint. | Needs a session, so a script first needs an approved session; per-device and per-session rate limits and size caps (section 7.7); approval mode catches the first order; owner kill switch "Pause customer ordering". | A determined attacker at an approved table. Caps limit the damage. |
| T6 | **Price or id tampering.** Edited requests change prices or tax. | Browser sends numbers. | The browser sends only ids and quantities. Prices, tax and service charge are read from the database. This also fixes F10 for staff ordering. | None. |
| T7 | **Ordering sold-out items.** A stale page or a script orders an unavailable item. | F8: no server check. | Every submission is validated against live availability; sold-out lines are rejected with a clear message (section 10). | None. |
| T8 | **Double submission.** A retry or double tap creates two orders. | Slow network. | A client-generated request id per submission; the database rejects a repeat (unique per device and request id). | None. |
| T9 | **Session theft or fixation.** Someone takes or plants a session token. | Token in a URL, or guessable. | 256-bit random token, only its hash is stored (like staff sessions), `HttpOnly`, `Secure`, `SameSite=Lax`, never put in a URL, a new token for every session. | Malware on the customer's phone. |
| T10 | **Cross-table or cross-business access.** A session for table 5 orders for table 6 or another restaurant. | Tampered ids. | The table and business are taken only from the session record, never from the request. Every query is scoped by them. Tests try to cross over (section 18). | None if tests stay in place. |
| T11 | **Staff misuse.** Lines deleted after serving, orders quietly changed. | Insider. | Audit table for session and line events; cancelling needs a reason; served lines cannot be deleted. | An owner changing their own records. |
| T12 | **Walk-out.** Without waiters, nobody notices a table that left. | No one watching. | Open tables older than a threshold are highlighted; closing an unpaid table needs a reason and is reported. | Customers can still leave; this only makes it visible. |
| T13 | **Kitchen flood.** Many orders arrive at once (attack or rush). | Normal busy period or abuse. | Per-session and per-business caps; owner "Pause customer ordering" switch; batches reduce noise. | Real rushes still need capacity. |
| T14 | **Script injection through notes.** A note contains markup. | Free text shown on staff screens. | Notes limited to 200 characters per line, control characters removed, rendered as text only (React escapes), never inserted as HTML; same rule for printed bills. | None. |
| T15 | **CSRF on customer endpoints.** | Cookie sent by another site. | `SameSite=Lax` cookie, JSON bodies only, and a same-origin check on every state-changing endpoint. | None. |
| T16 | **Privacy.** | Cookies and logs. | One functional cookie, no personal data stored; sessions and devices pruned after 30 days by the existing cleanup job. | None. |
| T17 | **Request squatting.** A stranger with the table's link sends a request so the real guests cannot start a session. | One live session per table. | A requested session holds requests from several devices (section 7.2); requests expire after 10 minutes; the per-IP limit applies; staff reject the fake one. | A short nuisance at worst. |

---

## 7. Table sessions

### 7.1 What a session is

A **table session** is a server-side record: this table, this restaurant, a status, an expiry. Each phone that is allowed to order holds a random cookie that maps to a **device** row inside the session. The cookie is not tied to the URL, so sharing the URL shares nothing.

### 7.2 Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Requested: customer sends first order (approve mode)
    Closed --> Open: staff opens table, or automatic mode
    Requested --> Open: staff approves
    Requested --> Closed: staff rejects, customer cancels, or request expires
    Open --> Open: more orders, devices join with the code
    Open --> BillRequested: customer asks for the bill
    BillRequested --> Open: customer orders more
    BillRequested --> Closed: payment recorded or staff closes
    Open --> Closed: payment recorded, staff closes, idle expiry, maximum age
```

Rules:
- **One live session per table.** Enforced by a unique partial index on `table_id` for statuses requested, open and bill-requested.
- **A `requested` session can hold requests from several devices.** Each device has its own waiting submission. Staff approve one; that device becomes the first device of the open session and the others must join with the join code. This stops a stranger who knows the table's link from "squatting" on the table by sending one request (T17).
- **Closing a session never completes the bill.** Idle expiry or "close" only stops customers from ordering. The tab stays open until payment, so no revenue is lost. Payment (`completePayment`) closes the session with reason `paid`.
- **Submissions still waiting for approval when a session closes** (for example payment is recorded at that moment) are rejected together with the session; the customer is told.
- **An unpaid tab from an earlier party blocks the next party.** The unique index allows only one open order per table (F2), so the next customers would silently add to the previous party's bill. Therefore, when a session is about to open on a table that still has an unpaid tab, staff must choose: record its payment, **write it off** (new status `written_off`, section 13.4, shown as a loss in reports), or deliberately continue it. Customers never see this choice.
- **Idle expiry** default 90 minutes without any customer activity. **Activity means** a submission, a line cancel, a bill request, a join, or a staff action on the session. Having the page open, and the page's own polling or live updates, do **not** count; otherwise a forgotten open phone would keep the session alive for ever. **Maximum age** default 6 hours. Both configurable per restaurant.
- **Requested** expires after 10 minutes without staff action; the customer sees "Staff have not confirmed yet. Please ask at the counter."
- **Moving a table** (`switchOrderTable`) moves the session with the tab. Devices are bound to the session, not to the table id, so they keep working and the header shows the new table number.
- **Replacing or archiving the table's QR** closes the live session with reason `table_replaced`.
- **Re-scan after close:** the menu is shown read-only with the message "Ordering is closed for this table. Please ask staff to open it."

### 7.3 Activation modes (decision D1)

Without waiters, "who lets a table start ordering" is the central question.

| Mode | How a table starts ordering | Strength | Cost |
|---|---|---|---|
| `staff_opens` | Staff press "Open table" when guests sit down. | Strongest. No remote or stale ordering is possible. | Staff must act at every seating; busy staff delay customers. Weakest on workload. |
| `approve_first_order` (**recommended default**) | The customer builds a cart and sends it. The table appears in the staff "Requests" list with the cart. Staff press Approve; the session opens and the order goes to the kitchen. Later orders in the same session need no approval. | Strong. A fake or remote first order is seen by a human before the kitchen sees it. One tap per table visit. | Needs a staff device watched during service. |
| `auto` | Anyone scanning can start ordering at once. | Weak. Remote ordering is possible while the session is open. | None. Only for restaurants that accept the risk; caps and short expiry still apply. |

Why the default is `approve_first_order`: it protects the kitchen from fake orders (T2, T5) and keeps the workload to one tap per table, and it works with the staff already present (cashier or owner). Restaurants with very high trust can choose `auto`; restaurants that want full control choose `staff_opens`.

### 7.4 Extra devices: the join code (decision D4)

People at one table have several phones. A second device that scans an open table cannot just join, or an outsider with the public link could join (T3).

- When a session opens, it gets a 4-digit **join code**. It is shown on the first device's screen ("Table 5, join code 4821") and on the staff table card.
- A new device must enter the code to order. Five wrong codes lock that device for 10 minutes.
- In `staff_opens` mode there is no approved first device, so **every** device, including the first, enters the code; staff tell the guests the code when they open the table (it is on the table card), or hand over a small card.
- The first device sees "A new device joined" and can remove it. Staff can remove any device.
- **Reset session** (staff) generates a new code and removes every device; the people at the table re-join with the new code, which staff read out or show. Used when a group leaves and the next group sits down, or when an outsider got in.
- Restaurants may switch the code off (devices join freely) if the extra step is unwanted.

### 7.5 The cookie

| Property | Value |
|---|---|
| Name | `tzs_table` |
| Value | 32 random bytes, base64url. Only the SHA-256 hash is stored. |
| Flags | `HttpOnly`, `Secure` (production), `SameSite=Lax`, path `/` |
| Lifetime | until the session expires; the server decides, not the cookie |
| Scope | maps to exactly one device in exactly one session. A new session issues new tokens. |

### 7.6 What every customer endpoint does first

1. Read the cookie, hash it, look up the device and its session.
2. Reject if the device is revoked, the session is not live, or the session expired. Expiry is checked on every call, not by a timer.
3. Take `business_id` and `table_id` **from the session record**.
4. Apply rate limits (7.7).
5. Only then do the work.

### 7.7 Limits (all configurable, these are the proposed defaults)

| Limit | Default |
|---|---|
| Lines per submission | 30 |
| Quantity per line | 20 |
| Note length per line | 200 characters |
| Submissions per device | 6 per 10 minutes; at least 10 seconds apart |
| Submissions waiting for approval per session | 3 |
| New session requests per IP | 10 per hour |
| Join-code attempts per device | 5, then 10 minutes locked |
| Orders per table per hour | 40 submissions |
| Bigger orders than the caps | placed by staff |

Rate-limit events reuse the existing mechanism in `lib/auth/rate-limit.ts`; the `kind` list in `010_auth_attempts.sql` is extended (section 13).

### 7.8 Kill switches

- **Pause customer ordering** (owner, one tap): customers see "Ordering is paused, please ask staff". Staff can still order. For rushes, kitchen problems or abuse.
- **Customer ordering enabled** (per restaurant, default off): the whole feature is invisible when off.

---

## 8. Customer flow

```mermaid
sequenceDiagram
    participant C as Customer phone
    participant S as Server
    participant ST as Staff screen
    participant K as Kitchen or bar screen
    C->>S: Scan QR, open /t/token
    S-->>C: Menu (read only) + table header
    C->>S: Send first order (cart, request id)
    S->>S: Validate items, prices, sold out, caps
    S-->>C: Waiting for staff (Requested)
    S-->>ST: New request: Table 5, 3 items
    ST->>S: Approve
    S->>S: Open session, create tab, tag stations, join code
    S-->>C: Approved, join code, live status
    S-->>K: New lines for your station
    K->>S: Preparing, then Ready
    S-->>C: Status updates
    C->>S: Order more (no approval needed)
    C->>S: Request bill
    S-->>ST: Table 5 wants the bill
    ST->>S: Record payment
    S->>S: Close session (paid)
    S-->>C: Thank you, ordering closed
```

### 8.1 Screens and states

| Situation | What the customer sees | What they can do |
|---|---|---|
| Menu, feature off for this restaurant | The menu as today | Browse only |
| Menu, no live session | Menu and a button "Start ordering" (approve or auto mode) or "Ask staff to open this table" (staff-opens mode) | Browse; start ordering |
| Cart | Items, quantities, per-item note, estimated total (items, tax, service charge), "Send order" | Add, remove, edit notes |
| Waiting for approval | "Waiting for staff to confirm your table" and a Cancel button | Cancel (before approval) |
| Rejected | "Staff could not confirm this order. Please ask at the counter." | Back to menu |
| Open session | Header "Table 5, ordering open"; the join code; live status per line (Sent, Preparing, Ready, Served) | Order more; cancel a line that is still Sent; tap "Received" on a Ready line (if D3 allows it); request the bill |
| Item sold out while ordering | The item is greyed with a **Sold out** badge; a line already in the cart is flagged | Remove it; send the rest |
| Bill requested | "Staff are coming with your bill" | Order more cancels the request |
| Paused | Banner "Ordering is paused, please ask staff" | Browse only |
| Closed or expired | "Ordering is closed for this table. Ask staff to open it." | Browse only |
| Outside opening hours | "We are closed. Ordering opens at 09:00." | Browse only |
| Offline or slow | Cart is kept on the phone; Send retries safely (same request id) | Wait |

Screen words versus stored values: **Sent** = `pending`, **Preparing** = `preparing`, **Ready** = `ready`, **Served** = `served`, **Cancelled** = `cancelled`.

The confirm screen says "You are ordering for **Table 5** at **Restaurant name**" in large type, so a customer who sat down at table 6 but scanned table 5's sticker notices before sending (E53).

### 8.2 Rules for the order itself

- A submission is **atomic**: all lines are accepted or none. If one line is invalid (sold out, removed from the menu), the server answers with the list of bad lines and nothing is saved; the customer fixes the cart and sends again.
- The customer sees an **estimated** total; the bill is final at the counter (staff may adjust).
- A customer can **cancel a line only while it is still Sent** (not yet Preparing). If the kitchen starts it at the same moment, whoever commits first wins and the other gets a clear message.
- A line the kitchen cannot make is cancelled by the kitchen with a reason, the item can be marked sold out in the same tap, the customer sees a message, and the bill adjusts.
- Notes are per **line** (allergies, "no onions"), not one note for the whole order. Today there is only an order-level note (F3).

---

## 9. Staff flows

### 9.1 Tables screen (owner, cashier)

Each table card shows a badge: **Closed**, **Request** (with cart preview), **Open** (with devices and the join code), **Bill requested**. Actions: Open, Approve, Reject, Reset session, Close, Close unpaid (reason). Tables open longer than the threshold (default 4 hours) are highlighted (T12). A badge counts pending requests, and a sound plays on a new request (audio needs one tap after the page loads; the existing code already handles that).

### 9.2 Station screens (kitchen, bar)

Each station has a queue with three columns: **New**, **Preparing**, **Ready**. A ticket is one table, showing only that station's lines, with notes. Buttons: Start, Ready, Cancel line (reason), Mark sold out. A second tab shows the **consolidated prep list** (section 12). The owner has an "All" view with both stations side by side.

A restaurant with `separate_bar` off has only the kitchen screen, and it receives every line.

### 9.3 Owner settings page

One page with: customer ordering on or off, activation mode, join code on or off, idle and maximum session time, separate bar on or off, batch window, "hold" off or on, auto-served minutes, sold-out reset policy, "Pause customer ordering". Every setting has one line of help text.

### 9.4 Menu setup additions

- Each category gets a **Station** dropdown (Kitchen or Bar). New categories default from the template type (beverage templates default to Bar, only if separate bar is on).
- Each item has an optional **Station override** (for example Irish coffee, ice cream).
- The availability toggle is renamed **Sold out** (the label shows "Sold out"; today it says Unavailable).

---

## 10. Sold out (requirement 2)

Most of this exists (F7). The gaps are the label, the server check, and the delay.

### 10.1 Behaviour

- Customer menu: an unavailable item shows a clear **Sold out** badge on the card and in the item sheet, the price is greyed, the Add button is disabled. The item stays visible (customers learn it exists) and sorts after available items in its category (decision D10 can change this).
- The owner toggle says **Sold out / Available**.
- Kitchen and bar can mark an item sold out directly from a ticket (one tap), for their own station's items.
- Staff ordering also stops offering sold-out items (it already hides them in search) and now the server rejects them too.

### 10.2 Propagation

The menu page is cached for 900 seconds (F9). Sold-out state must not be stale for ordering:

- The page stays cached for static content (names, photos, prices), but **availability is fetched live** from a tiny uncached endpoint (`GET /api/t/<token>/availability`, returns only the ids of sold-out items). It is requested on page load and every 20 seconds while the page is visible (the open-session screen uses the same SSE stream as order status).
- Toggling sold out also calls the existing menu-cache invalidation so the cached page refreshes promptly.
- **The server check at submission is the real guard.** The live endpoint only makes the screen honest.

### 10.3 Cart race

If an item sells out while it is in a cart: the submission fails with a 409 listing the sold-out lines, the cart marks them, and the customer sends the rest. If the item sells out **after** the order was accepted (kitchen ran out): the kitchen cancels that line with a reason (8.2).

### 10.4 Reset policy (decision D10)

`manual` (default; the owner turns it back on), or `daily`: items marked "sold out for today" return automatically at opening time (Bhutan time). Implementation: nullable `sold_out_until` on the item; the live check treats it as available once passed. Per-size sold out is not needed in version 1.

---

## 11. Kitchen and bar routing (requirement 4)

### 11.1 Model

- Setting `separate_bar` per restaurant (default **off**: everything goes to the kitchen).
- `menu_categories.station` (kitchen or bar, default kitchen) and optional `menu_items.station` override.
- **Effective station of a line** = if `separate_bar` is off then `kitchen`, else the item's override, else its category's station.
- The effective station is **copied onto the line when it is placed** (like the existing name and price snapshot), so a later menu change does not move work that is already in a queue.

### 11.2 Defaults

Template categories are already typed food or beverage in code (F14), so they give a starting value. Custom categories (Old Factory has Whiskey, Beer, Hot Beverages, In-House Ice Cream and so on) are chosen by the owner in Menu Setup, with a one-time prompt when `separate_bar` is switched on: "Which categories does the bar prepare?" with the likely drink categories pre-ticked. Hot drinks (tea, coffee) and ice cream are the usual disagreements, which is exactly why the category setting and the item override both exist.

### 11.3 Mixed orders

One submission with a burger and a beer creates one tab, two lines with different stations. The kitchen ticket shows the burger, the bar ticket shows the beer. Statuses are per line. The customer sees both lines in one list; the table's order is complete only when every line is served. Drinks may be ready before food: that is normal and visible.

### 11.4 Notifications

A station only gets sound and badge counts for its own lines. A drinks-only order does not ring the kitchen. The owner "All" view gets everything.

### 11.5 Changing the setting mid-service

Switching `separate_bar` or moving a category only affects **new** lines. The settings page offers a "Re-route open lines" action for the case where the owner flips the switch during service. If separate bar is on but nobody is logged in at the bar, lines stay visible in the owner view with a warning after 5 minutes of no pickup.

---

## 12. Bulk consolidation (requirement 3)

### 12.1 What it means

Consolidation shows the kitchen **one combined prep list per time window** across tables, for example "Pork Momo, Regular: 7 portions (T1 x2, T4 x3, T9 x2)", and notifies the kitchen when a batch is ready to start. It is a **view and a notification**, not a delay, unless the owner turns on "hold" (decision D5).

### 12.2 Windows (decision D6)

`batch_window_minutes` per restaurant, `0` means off. A **rolling window**: the window opens when the first unbatched line for a station arrives and closes after N minutes. Lines placed in that time belong to the batch. A line placed after the close opens the next batch. The kitchen can press **Send now** to close early.

Why rolling and not clock-aligned (every :00, :10): a rolling window never splits a table's rush across a clock boundary and never produces empty windows at quiet times.

### 12.3 Two views, one source of truth

| View | Purpose |
|---|---|
| **Tickets** (by table) | What each table ordered; lines appear immediately (no hold); status per line |
| **Prep list** (by batch) | Combined counts per item and size, with the tables behind each number; batch header "12:10 to 12:20, 18 portions, 6 dishes, 7 tables" |

Both read the same lines. The prep list is computed by a query that groups lines by item, size and note; **notes keep lines separate in the count when they differ** ("no onions" is not merged with plain).

### 12.4 Actions

- **Start batch** and **Mark all ready**: bulk actions that update every line in the batch, one by one, so each table still gets correct per-line status. There is no "partial allocation" magic in version 1: partially ready batches use per-line actions.
- A line cancelled after the batch notification updates the counts and sends a small notice ("minus 1 Pork Momo, T4").

### 12.5 Notification

Batch close raises a sound and badge on the station screen. The decision "who wins" for closing a batch is made **in the database** (`UPDATE ... WHERE status = 'open' AND closes_at <= now() RETURNING id`), so two server instances can never notify twice, and no timer lives only in memory.

### 12.6 Interaction with stations

Batches are per station. A bar batch and a kitchen batch from the same minute are separate.

---

## 13. Data model, API and realtime

All SQL below is a **sketch** to make the plan concrete. Final names and constraints are decided in the implementing PRs. New files continue the numbering in `db/local/` (next is 013).

### 13.1 Settings and menu

```sql
-- 013_business_settings.sql
CREATE TABLE public.business_settings (
  business_id uuid PRIMARY KEY REFERENCES public.business_information(id) ON DELETE CASCADE,
  customer_ordering_enabled boolean NOT NULL DEFAULT false,
  ordering_paused boolean NOT NULL DEFAULT false,
  activation_mode text NOT NULL DEFAULT 'approve_first_order'
    CHECK (activation_mode IN ('staff_opens','approve_first_order','auto')),
  join_code_required boolean NOT NULL DEFAULT true,
  session_idle_minutes integer NOT NULL DEFAULT 90,
  session_max_minutes integer NOT NULL DEFAULT 360,
  kitchen_can_approve boolean NOT NULL DEFAULT false,
  separate_bar boolean NOT NULL DEFAULT false,
  batch_window_minutes integer NOT NULL DEFAULT 0,       -- 0 = off
  batch_hold boolean NOT NULL DEFAULT false,
  auto_served_minutes integer,                           -- null = off
  sold_out_reset text NOT NULL DEFAULT 'manual' CHECK (sold_out_reset IN ('manual','daily')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The migration also inserts one default row for every existing business; the business setup flow
-- inserts one for each new business. Code treats a missing row as "all defaults".

-- 014_menu_stations.sql
ALTER TABLE public.menu_categories
  ADD COLUMN station text NOT NULL DEFAULT 'kitchen' CHECK (station IN ('kitchen','bar'));
ALTER TABLE public.menu_items
  ADD COLUMN station text CHECK (station IN ('kitchen','bar')),   -- null = use the category
  ADD COLUMN sold_out_until timestamptz;
```

### 13.2 Order lines move into a table (decision D7, recommended)

Today lines are a JSON array (F3) updated by read, change, write (F11). With customers and three kinds of staff changing the same order at once, that loses updates, and per-station and per-batch queries on JSON are awkward.

Proposal: a real `order_items` table, one row per line, plus `order_submissions`.

```sql
-- 015_order_items.sql
CREATE TABLE public.order_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  order_id uuid REFERENCES public.orders(id),          -- null until accepted
  session_id uuid,                                      -- null for staff-placed
  device_id uuid,
  source text NOT NULL CHECK (source IN ('staff','customer')),
  status text NOT NULL CHECK (status IN ('awaiting_approval','accepted','rejected','cancelled')),
  client_request_id text,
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
  status text NOT NULL CHECK (status IN
    ('awaiting_approval','pending','preparing','ready','served','cancelled')),
  batch_id uuid,
  placed_at timestamptz NOT NULL DEFAULT now(),
  preparing_started_at timestamptz, ready_at timestamptz,
  served_at timestamptz, cancelled_at timestamptz,
  cancelled_by uuid, cancel_reason text
);
CREATE INDEX order_items_station_status_idx ON public.order_items (station, status);
CREATE INDEX order_items_order_idx ON public.order_items (order_id);
```

What it buys: per-line row locking (no lost updates), cheap station and batch queries, `ready_at` and cancel history, and room for per-line notes and per-line cancellation reasons.

What it costs: the roughly 10 files that read the line shape (F16) change; receipts and payment maths must be re-checked; the cutover import converts existing JSON lines into rows (the importer already runs once, so this is the cheapest moment); in-flight open orders at the cutover must be zero (the runbook already asks for a write freeze).

**Fallback if rejected:** keep JSON, add `SELECT ... FOR UPDATE` on the order row inside a transaction for every line change, and add `station`, `note`, `ready_at`, `batch_id` to each JSON line. It works but station and batch queries stay awkward and every line change rewrites the whole order.

`orders` keeps being the tab (one open per table, unique index stays). Totals are computed server-side from accepted, non-cancelled lines using the rates read from `business_information`.

### 13.3 Sessions, devices, audit, batches

```sql
-- 016_table_sessions.sql
CREATE TABLE public.table_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business_information(id),
  table_id uuid NOT NULL REFERENCES public.restaurant_tables(id),
  status text NOT NULL CHECK (status IN ('requested','open','bill_requested','closed')),
  join_code text,
  requested_at timestamptz, opened_at timestamptz, closed_at timestamptz,
  opened_by uuid REFERENCES public.users(id),
  close_reason text CHECK (close_reason IN
    ('paid','staff','idle','max_age','rejected','request_expired','table_replaced','unpaid_walkout')),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX table_sessions_one_live_per_table
  ON public.table_sessions (table_id) WHERE status <> 'closed';

CREATE TABLE public.table_session_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.table_sessions(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  label text,                                  -- "Device 1", "Device 2"
  joined_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE public.table_session_events (        -- audit
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL, session_id uuid, actor_user_id uuid, device_id uuid,
  kind text NOT NULL,                            -- opened, approved, rejected, closed, reset, kicked, line_cancelled ...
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

### 13.4 Roles and rate limits

```sql
-- 018_roles.sql
ALTER TABLE public.user_profiles DROP CONSTRAINT user_profiles_role_check;
UPDATE public.user_profiles SET role = 'cashier' WHERE role = 'waiter';
ALTER TABLE public.user_profiles ADD CONSTRAINT user_profiles_role_check
  CHECK (role IN ('super-admin','restaurant-owner','cashier','kitchen','bar'));

-- 019_rate_limit_kinds.sql   (extends the CHECK in 010_auth_attempts.sql)
-- add: 'table_session_ip', 'table_join_code', 'customer_order_device'

-- 020_order_write_off.sql   (lets staff clear an unpaid tab so the next party can order, section 7.2)
-- orders.payment_status: ('pending','completed')  ->  ('pending','completed','written_off')
-- plus written_off_at, written_off_by, write_off_reason on orders
```

(Constraint names above are placeholders; the real names must be read from the database before writing each migration. `written_off` orders are excluded from revenue, receipts and payment history, and shown separately in reports. The seed and the importer need the new value in their checks.)

### 13.5 Customer endpoints (all authenticate themselves, F15)

| Endpoint | Purpose |
|---|---|
| `POST /api/t/[token]/session` | Ask to start ordering (creates or reuses a `requested` or `open` session, depending on mode). Rate limited by IP. |
| `POST /api/table-session/join` | Join an open session with the join code. |
| `GET  /api/table-session` | Session state, join code, the table's lines and statuses. |
| `POST /api/table-session/orders` | Send a submission (items, notes, `client_request_id`). Atomic. |
| `POST /api/table-session/lines/[id]/cancel` | Cancel a line while it is still Sent. |
| `POST /api/table-session/bill` | Request the bill, or withdraw the request. |
| `GET  /api/table-session/stream` | SSE for this session only (its own table's lines and status). |
| `GET  /api/t/[token]/availability` | Sold-out item ids. Public, uncached, tiny. |

Staff actions are server actions in the existing style (return `{ success, data?, error? }`): approve, reject, open, close, reset, kick device, cancel line, set sold out, set station status, close batch, update settings.

### 13.6 Realtime

- The order trigger from `005_order_notify.sql` is extended (ids only) to fire for `order_items`, `table_sessions` and `table_session_devices`.
- Staff SSE gets an optional `station` filter and a `sessions` channel; the owner gets all.
- The **customer** SSE is new and scoped by the session cookie to that table's lines and status. It never carries other tables' data.
- Missed events are covered by refetch on reconnect (as today). Customer screens also refetch every 30 seconds while visible.
- All of this needs the single long-lived Node process we already require; with more than one instance the `LISTEN` fan-out is per process, so batch decisions and expiry are made in SQL (principle 8).

### 13.7 Files that will change (approximate)

`db/local/*` (new migrations and seed), `proxy.ts` (roles), `lib/actions/order/actions.ts` (split into a shared order service used by staff and customers), `lib/actions/payment/actions.ts`, `lib/actions/analytics/actions.ts`, `lib/actions/employee/actions.ts` and employee screens (roles), `lib/types/order.ts`, `components/order/*` (status dropdown, summary, payment dialog), `app/t/[token]/*` (cart, status, session UI), `app/owner-dashboard/*` (tables, kitchen, bar, settings), `components/menu-setup/*` (station, sold out), `lib/realtime/*`, new `lib/table-session/*` and `app/api/table-session/*`, the cleanup endpoint (prune sessions, devices, events).

---

## 14. Edge cases and flaws register

Each row is a case we must handle or consciously accept.

### Sessions

| ID | Case | Handling |
|---|---|---|
| E1 | Customer clears cookies or switches browser mid-meal | Re-join with the join code; otherwise ask staff to reset the session |
| E2 | Phone battery dies, group continues on another phone | Join code on the new phone |
| E3 | Two parties share one long table or bar | One session and one tab per table in version 1; use separate table numbers for separate parties. Seat or tab names are a later option |
| E4 | A second person scans while the first is still waiting for approval | Shows "Waiting for staff"; joining needs the code once approved |
| E5 | Staff forget to close a table | Idle expiry stops ordering; the bill stays open; long-open tables are highlighted |
| E6 | Customers leave without paying | Staff close with reason "walked out" and write the tab off (E51); it is reported as a loss, not as revenue |
| E7 | Customer pays, then wants dessert | Payment closes the session; a new session needs a new approval. Optional "grace minutes after payment" setting, default 0 |
| E8 | Staff move the table (`switchOrderTable`) | Session and devices follow the tab; the header shows the new number |
| E9 | QR is replaced or the table is archived during a session | Session closes (`table_replaced`); the tab stays |
| E10 | Business hours end during a session | New submissions blocked after closing time plus a grace; the open tab stays |
| E11 | Time zone | All time rules use the app time zone (Bhutan time); the server stores UTC |
| E12 | Ordering paused or feature off | Banner, menu still works; staff can still order |
| E13 | Legacy `/menu/<business>/<table>` link | Shows the menu only; ordering never works there |
| E14 | Same phone, two browser tabs | One cookie; fine; request ids prevent duplicates |
| E15 | Server restarts | No in-memory state; sessions, expiry and batches come from the database |
| E51 | An earlier party left an unpaid tab and the next party sits down | Before a session can open, staff pay the old tab, write it off, or deliberately continue it (7.2); otherwise the new party would silently add to the old bill |
| E52 | Payment is recorded while a submission is still waiting for approval | The waiting submission is rejected together with the session and the customer is told |
| E53 | A customer scanned the neighbouring table's sticker | The confirm screen names the table in large type; staff see the table number at approval; "move table" exists (E8) |
| E54 | A stranger sends a request to occupy the table's request slot | A requested session holds several requests; staff reject the fake one; the per-IP limit applies (T17) |

### Orders

| ID | Case | Handling |
|---|---|---|
| E16 | Item sells out while in a cart | 409 with the list of sold-out lines; cart marks them; the rest can be sent |
| E17 | Price changes while in a cart | The confirm screen shows current prices; the server always uses current prices |
| E18 | Item or size deleted from the menu | 409 with a clear message |
| E19 | Two phones submit at the same time | One transaction per submission; the unique open-order index and a row lock keep a single tab; both submissions succeed |
| E20 | Double tap or retry | `client_request_id` is unique per device; the repeat returns the first result |
| E21 | Huge orders | Caps (7.7); bigger orders go through staff |
| E22 | Customer cancels a line as the kitchen starts it | Whoever commits first wins; the loser gets a clear message |
| E23 | Kitchen cannot make an item | Kitchen cancels the line with a reason and can mark it sold out; the customer is told; the bill adjusts |
| E24 | Staff edit the order while the customer adds to it | Both use the same order service with row locking (13.2); no lost updates |
| E25 | Tax and service charge | Read from `business_information` on the server; the client value is ignored. This also removes F10 for staff ordering |
| E26 | Rounding | One rule shared by customer estimate, bill and receipt (reuse the existing receipt helper) |
| E27 | Cancelled lines | Excluded from totals, receipts and "items sold" analytics, kept in the audit trail |
| E28 | Notes with markup or very long text | Limit, strip control characters, render as text only |
| E29 | Allergy notes | Shown prominently on the ticket; the customer screen says notes are requests, not guarantees |

### Stations

| ID | Case | Handling |
|---|---|---|
| E30 | Bar is on but nobody is logged in at the bar | Lines show in the owner view with a warning after 5 minutes |
| E31 | A category moves from kitchen to bar mid-service | Only new lines move (the station is copied onto the line) |
| E32 | Separate bar is switched on or off mid-service | Same; plus the "Re-route open lines" action |
| E33 | Items that fit neither (Irish coffee, ice cream) | Item-level station override |
| E34 | Set menus with a food and a drink | Out of scope for version 1; staff enter the parts as separate lines |
| E35 | Food ready before drinks, or the reverse | Per-line status; the customer sees which part is ready |
| E36 | Kitchen printers | Out of scope; the ticket layout is print-friendly so it can be added |

### Batches

| ID | Case | Handling |
|---|---|---|
| E37 | A line arrives after the batch closed | Opens the next batch |
| E38 | A line is cancelled after the batch notification | Counts update and a small notice is shown |
| E39 | Kitchen screen closed when a batch ends | Sound needs an open, interacted page; the owner dashboard also shows the badge; kitchens should keep a tablet open |
| E40 | Partly ready batch (5 of 7) | Per-line actions; no automatic allocation in version 1 |
| E41 | Very quiet period | The batch holds one order; the ticket already showed it immediately |
| E42 | Two server instances | The DB statement that closes a batch returns the row to only one of them |
| E43 | Differing notes on the same dish | Counted as separate rows in the prep list |

### Accounts and operations

| ID | Case | Handling |
|---|---|---|
| E44 | Existing waiter accounts | Role value renamed to `cashier`; same logins; in the cutover import the same mapping |
| E45 | A restaurant with owner and kitchen only | The owner approves, or `kitchen_can_approve` is turned on |
| E46 | Shared kitchen tablet stays logged in | Staff sessions last 7 days; the kitchen screen reconnects after a drop |
| E47 | Analytics | Add bar versus kitchen split and customer versus staff source; written-off tabs and cancelled lines shown separately; peak hours unchanged |
| E48 | Data retention | Sessions and devices pruned after 30 days, audit events after 1 year, by the existing cleanup endpoint |
| E49 | Existing open orders at the cutover | The runbook's write freeze means none; the importer converts JSON lines to rows |
| E50 | Existing weakness: client-supplied rates, no lock on line updates | Fixed as part of phases 1 and 3, not left for later |

---

## 15. Delivery plan

Each phase is one or more small PRs into `development`, each reviewable on its own. The feature stays **off by default** (`customer_ordering_enabled = false`) until the last phase and a pilot.

| Phase | Content | Depends on | Rough size |
|---|---|---|---|
| **0** | This plan reviewed; decisions D1 to D10 answered | none | review time |
| **1. Sold out** | "Sold out" label and wording; server check at submission (staff path too); live availability endpoint; kitchen toggle comes in phase 4; read tax rates on the server | none | 1 to 2 days |
| **2. Roles** | `bar` and `cashier` roles; migrate `waiter`; permission matrix; proxy and screens; decide who serves (D3) | none | 2 to 3 days |
| **3. Order lines and service** | `order_items` and `order_submissions`; shared order service; row locking; per-line notes; importer change | 0 | 3 to 4 days |
| **4. Stations** | `business_settings`; category and item station; line tagging; station screens; owner "All" view; kitchen sold-out toggle | 2, 3 | 3 days |
| **5. Table sessions (staff side)** | sessions, devices, audit; Tables screen badges and actions; unpaid-tab write-off; settings page; expiry and cleanup; kill switches | 2, 3 | 4 to 5 days |
| **6. Customer ordering** | public endpoints; cart and status UI; join code; limits; customer SSE; behind the flag | 3, 4, 5 | 5 days |
| **7. Consolidation** | batches; prep list view; notifications; bulk actions | 4 | 3 days |
| **8. Polish** | analytics split; hold option; grace after payment; accessibility; docs | 6, 7 | 2 days |

Rough total: **3 to 4 weeks** of focused work for one developer, mostly phases 3, 5 and 6. This is an estimate to be corrected by whoever implements it.

Order of work: phases 1, 2 and 3 can run in parallel (they touch different files), then 4 and 5 in parallel, then 6, then 7 and 8. Phase 3 should land before the production cutover; phases 1 and 2 are small enough to land before or after it.

### Acceptance criteria (summary)

- **1:** a sold-out item cannot be ordered by any path; the customer sees "Sold out" within 30 seconds of the toggle; staff ordering respects it.
- **2:** no `waiter` value remains; each role can do exactly what the matrix says and nothing else (tested).
- **3:** two simultaneous updates to one order never lose a change (tested with parallel requests); receipts and payments give the same totals as before for existing orders.
- **4:** with the bar off, every line goes to the kitchen; with it on, drinks go to the bar; each screen shows only its lines.
- **5:** a session can be opened, approved, reset, expired and closed; idle expiry never completes a bill; `table_replaced` and payment close it.
- **6:** every item in section 18's security tests passes; a full order from scan to served works on a phone.
- **7:** counts in the prep list match the tickets exactly; a batch notifies once, also with two server instances.

### Rollout

1. Merge phases behind the flag; seed data covers a bar role and a cashier.
2. Pilot with one restaurant in `approve_first_order` mode for one week, kitchen and counter staff briefed.
3. Review the audit table and rate-limit events after the pilot; tune the limits.
4. Offer it to other restaurants one by one. Old Factory and The Basement keep today's behaviour until their owners choose.
5. Cutover coordination: the Postgres cutover (Hemanthlepcha) happens with or before these migrations; the importer must default every new column and convert lines (13.2).

---

## 16. Decisions needed

Each has a recommendation, so a plain "agreed" is a valid answer.

| ID | Question | Recommendation | Who decides |
|---|---|---|---|
| **D1** | Default activation mode | `approve_first_order`; keep the other two as options | Owners, Hemanthlepcha |
| **D2** | Who approves and closes tables | New `cashier` role (the renamed waiter), owner always can; optional "kitchen may approve" | Owners |
| **D3** | Who marks items **served** now that waiters are gone | Kitchen and bar mark Ready; the customer can tap "Received"; items auto-served after N minutes (default off); cashier and owner can override | Owners |
| **D4** | Join code for extra devices | On by default | Hemanthlepcha |
| **D5** | Consolidation: only notify, or hold orders until the window ends | Notify only at first; hold as a later option (holding delays customers) | Owners |
| **D6** | Batch window style and default | Rolling window, default 10 minutes, off until the owner sets it | Owners |
| **D7** | Normalize order lines into a table before the cutover | Yes (13.2) | Hemanthlepcha |
| **D8** | Session limits | 90 minutes idle, 6 hours maximum | Owners |
| **D9** | Customer cancel window | Until the line is Preparing | Owners |
| **D10** | Sold-out sorting and reset | Sold-out items stay visible, sorted last; manual reset, optional daily reset | Owners |
| D11 | Block ordering outside opening hours | Yes, with a 30 minute grace | Owners |
| D12 | Show an estimated total to the customer | Yes, marked as an estimate | Owners |
| D13 | Per-line notes | Yes (replace the single order note for customer orders) | Hemanthlepcha |
| D14 | Staff notification device | Phone or tablet with the staff screen open; sound after one tap; no push notifications in version 1 | Owners |

---

## 17. Alternatives considered

| Alternative | Why not (for now) |
|---|---|
| **Geolocation check** (must be near the restaurant) | Poor accuracy indoors, permission prompts frighten customers, easy to spoof. Could be a soft signal for staff later. |
| **Restaurant Wi-Fi or IP check** | Only works where guests use the Wi-Fi; mobile-data customers would be blocked. |
| **SMS or phone OTP** | Cost, delay, and it collects personal data we do not want. |
| **Rotating QR on a table tablet or NFC tag** | Hardware cost and upkeep. Good future option for high-risk venues. |
| **Printed static PIN on the table** | Same weakness as the QR: anyone who sat there once knows it. |
| **Staff must open every table** | Strongest, but brings back the staff workload this feature exists to remove. Kept as a mode. |
| **Keep order lines as JSON with locking** | Works as a fallback (13.2) but leaves slow, awkward station and batch queries and whole-order rewrites. |
| **Separate orders per station** | Breaks the one-tab-per-table rule, complicates payment and receipts. Lines tagged by station give the same routing without that. |
| **Hold orders until the window ends by default** | Delays food for customers; the kitchen already gets the combined view without holding. |

---

## 18. Testing strategy

**Unit and integration tests** (the repo has Vitest; database-touching tests use the Docker dev database, not mocks, because the important rules live in SQL: unique indexes, row locks, expiry queries):

- station tagging: every combination of `separate_bar`, category station, item override;
- session lifecycle and expiry: every transition in 7.2, idle and maximum age, request expiry, the "closing never completes the bill" rule;
- limits: each cap in 7.7 returns the right error;
- consolidation counts: prep list equals ticket totals, notes keep rows apart, cancelled lines excluded, batch closes once under concurrent callers;
- totals: customer estimate, bill and receipt agree.

**Security tests** (each must pass before the feature leaves the flag):

| ID | Attempt | Expected |
|---|---|---|
| S1 | Order with no cookie | 401 |
| S2 | Order with a cookie from a closed session | 401 |
| S3 | Order with an expired session | 401, and the session is marked closed |
| S4 | Table 5's cookie, body names table 6 or another business | The body is ignored; the order lands on table 5 only |
| S5 | Prices, tax rate or station sent in the body | Ignored; server values used |
| S6 | Sold-out item in a submission | 409, nothing saved |
| S7 | Same `client_request_id` twice | One order |
| S8 | Join code wrong 5 times | Device locked for 10 minutes |
| S9 | A revoked device keeps ordering | 401 |
| S10 | Legacy `/menu/<business>/<table>` link tries to order | No such endpoint works without a session |
| S11 | Note with markup | Stored and shown as text |
| S12 | Customer SSE asks for another table | Only its own table's events |
| S13 | Spam beyond caps | 429 and no new rows |
| S14 | Cashier or kitchen role calls an action outside the matrix | 403 |

**Manual QA script** on the seeded dev data: scan, request, approve, order, second device joins, kitchen and bar progress, sold-out toggle live, bill, pay, re-scan after close, expiry by shortening the idle setting. The seed gains a `bar` and a `cashier` user.

**Load check:** a small script with 30 tables sending orders every 20 seconds for 10 minutes against one server instance; watch response times, SSE delivery delay and database connections (the pool is 10).

---

## 19. Risks and success measures

| Risk | Mitigation |
|---|---|
| Scope is large | Phased PRs, each useful alone; flag off by default |
| Normalizing lines touches payments and receipts | Same-totals tests on existing orders; do it before the cutover when there is no live data |
| Staff do not watch the Requests list | Sound alert, badge count, `auto` mode as a documented option, request expiry message for the customer |
| One long-lived Node process is a single point of failure | Already the deployment model; expiry and batches live in the database so a restart loses nothing |
| Customers frustrated by approval | One approval per table visit; clear waiting screen; the mode can be changed |
| Owners disagree on routing defaults | Per-category and per-item settings; one-time setup prompt |
| Realtime misses an event | Refetch on reconnect and every 30 seconds |

Success measures (compared before and after in the pilot restaurant): time from order to "preparing"; number of orders staff typed by hand; number of orders rejected or cancelled; number of customer complaints about wrong table or wrong order; share of tables that needed a session reset; kitchen screen response time.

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

Additional constraints given with this request: there is no waiter user any more; some owners want drinks routed to a bar and everything else to the kitchen; other restaurants have no separate bar, so food and drinks both go to the kitchen.

## Appendix B. Requirement coverage

| Requirement | Where it is addressed |
|---|---|
| 1 Customer self-service ordering | sections 7, 8, 13.5; phases 3, 5, 6 |
| 2 Sold-out labels | section 10; phase 1 (and 4 for the kitchen toggle) |
| 3 Bulk consolidation | section 12; phase 7 |
| 4 Kitchen and bar split | section 11; phases 2 and 4 |
| Concern 1 old scans | T1; section 7.2 |
| Concern 2 remote use of the URL | T2, T3; sections 7.3, 7.4 |
| Concern 3 orders from outside the table | T3, T5; sections 7.3 to 7.7 |
| Staff approval before activating | mode `approve_first_order` (7.3) |
| Staff can close or reset a session | 7.2, 7.4, 9.1 |
| Expiry time per table | 7.2 (idle and maximum age) |
| No waiter | section 5; decisions D2, D3 |
| Restaurants without a separate bar | `separate_bar` off sends all lines to the kitchen (11.1) |
