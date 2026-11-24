# Ordering flow audit and recommended design

> **Superseded by the [revised audit](ordering-flow-audit-2026-11-24-revised.md); kept for reference.** The revised version corrects several points here (F05 send already has a request ID, F07 is narrower, the F05b, F06 and F15 nuances, and the flow diagram) and re-prioritises the findings.

Date: 24 November 2026 (Asia/Thimphu). Application: Toh Zawa Sho, `tohzawasho.com`, the production VPS.

## 1. Main conclusion

Keep customer self-ordering, the shared table cart, and kitchen/bar routing. The application already has substantial server-side safeguards. The most valuable next step is to make the boundaries between those systems reliable: cart edits, reviewed submissions, table moves, staff deployments, and payment finalization.

**Fix first:** deployed staff-page action failures; table moves losing phone access; lost/conflicting cart changes; submitting a different cart or price from the one reviewed; non-atomic payment recording; kitchen groups losing table notes or combining separate cooking actions.

This report distinguishes defects demonstrated by local execution, defects established by source inspection, live observations, and recommendations. It does not claim every possible race or visual interaction has been exercised. No production orders, payments, customer memberships, settings, or deployments were changed.

### Evidence and version

- App and scheduler containers both use `tohzawasho-app:41ec2400e05ee2e8ce18edcadf5620725fe84cb8`; both were healthy when checked. PostgreSQL is `18-alpine`; Caddy is `2-alpine`.
- The local working tree was on older commit `0650f5a`. Audit source was extracted from **41ec240** into an isolated temporary directory, without switching branches or changing application code.
- Production migration history contained 28 entries, latest filename `031_housekeeping.sql`. This checks the ledger, not a byte-for-byte comparison of all deployed SQL functions.
- Source references below mean **41ec240**, not the currently checked-out older files. Browse the [audited source tree](https://github.com/naba-bt/tohzawasho/tree/41ec2400e05ee2e8ce18edcadf5620725fe84cb8).
- Verification output is saved in [test-results.txt](evidence/test-results.txt). Public browser screenshots (mobile menu, dish sheet, name prompt) are kept locally, not in the repo.
- Existing tests: **475 passed** in the normal run, plus **431 passed** in the isolated database run: **906 total**. Database tests used the project's disposable PostgreSQL 17 harness, not production PostgreSQL 18.
- Seven additional audit checks reproduced specific problems. The [reproduction patch](evidence/ordering-audit-reproductions.patch) preserves them. These tests assert the observed defective behavior; passing means reproduction succeeded, not that the defect is fixed.
- A fresh Chromium browser inspected the public TEST Cafe menu at 320, 390, and 768 CSS-pixel widths and opened a dish sheet and the pre-join name prompt (without submitting a name). No horizontal document overflow or JavaScript page errors were observed in that limited run. All non-GET/HEAD requests were blocked; none were attempted during this menu/sheet/name-prompt inspection.
- UI findings principally come from tracing rendered components, handlers, and data flow. Authenticated staff/customer journeys were not driven end-to-end in a browser with real accounts. Accessibility and real-device usability remain acceptance work, not certified results.

### Production observations

Read-only SQL found 13 completed, 1 pending, and 5 written-off orders; 29 closed table sessions and no active sessions at the time of inspection. There were **zero** payment rows attached to non-completed orders, completed orders without payments, completed-order lines still pending/preparing/ready, or expired unclosed sessions. The database enforces one payment per order. These are reassuring point-in-time checks of a small dataset, not proof that concurrent operations are safe.

A bounded sample of the last 24 hours of logs contained **688 missing Server Action errors** and 16 malformed Server Reference errors. An access-log sample contained **549 HTTP 409s on `/owner-dashboard/order`**. A subsequent sample classified 545 conflicts as POSTs carrying a Next-Action header with a Chrome user agent. Samples were taken at different times and are not exact joined counts. Two 502s occurred on the public availability endpoint. No deadlock or timeout text appeared in the sampled application lines. User-agent strings alone do not prove legitimate traffic.

## 2. Findings and fixes

Priority: **P1** = address before expanding live ordering; **P2** = next reliability/UX iteration; **P3** = operational hardening. “Source” means established in code but not reproduced through the complete live UI.

### F01 — Staff screens encounter deployment/action mismatches — P1, live observation

**Evidence:** log counts above; `next.config.ts`, `Dockerfile`, `deploy/app/deploy.sh`; staff components call Server Actions repeatedly. No deployment ID is configured in the audited Next config.

**Trigger and impact:** a staff screen left open across deployment can call action identifiers unavailable on the new build. The observed errors are consistent with this; the precise cause of every log entry remains unproven. A cook or owner may see failed refreshes/actions while the container health check remains green.

**Change:** tag browser and server builds with a deployment ID; detect incompatible versions, show “An update is ready,” preserve any unsent staff order/payment draft, then reload safely. Refresh authoritative state before retrying a mutation. Do not blindly replay payments or sends. Keep compatible assets available through rollout where supported. A stable action encryption key matters for multiple instances, but does not by itself make removed action IDs valid.

**Verify:** leave owner and kitchen pages open during a deployment; both recover, retain drafts, and perform the next action once. Monitor missing-action errors and 409 reasons by release. The [installed/current Next self-hosting guidance](https://nextjs.org/docs/app/guides/self-hosting) describes deployment IDs and version-skew handling; implementation must follow the installed version.

### F02 — Moving a table strands the customer's table-specific cookie — P1, reproduced

**Evidence:** `lib/sessions/http.ts:51–58`; `db/local/018_order_write_off.sql:100–128`; `lib/actions/order/actions.ts:624`; reproduction “moving the order strands a table-specific cookie on both menus.”

**Trigger:** a phone joins T1 and receives `tzs_table_<T1>`. Staff move the order to T2. The database moves the device/session to T2, but the browser still has the cookie named T1. T1 rejects it because the device now belongs to T2; T2 does not look under T1's cookie name. The local route/database test returned `state: none` on both menus.

**Change:** provide a server-validated relocation flow for an existing cookie holder. The old context should return an explicit “Your party moved to T2” result and rotate/set the destination cookie on that phone, without exposing membership to arbitrary QR scanners. Each member phone must recover independently. Preserve multi-table isolation. Do not simply reuse any unrelated table cookie.

Also stop silently closing a destination table's draft/awaiting session: the move trigger currently does that. Require an explicit occupied-destination decision with an explanation of affected guests and drafts.

**Verify:** captain and guest phones, both old and destination QR pages, preexisting destination cookie, occupied destination, refresh, and concurrent payment/move. The same party and bill survive; another party is never silently displaced.

### F03 — Cart edits can silently overwrite another edit — P1, reproduced

**Evidence:** `lib/sessions/basket.ts:97–121`; `components/customer-menu/useSharedOrder.ts:162–195`.

**Trigger:** two tabs/authorized people both see quantity 1 and set it to 2. Both writes succeed; final quantity is 2, despite two independent increments. Row locks serialize SQL, but PATCH accepts no expected version. Notes and deletes have the same stale-intent issue.

**Change:** use atomic quantity deltas with mutation IDs for +/−, and expected row versions for absolute quantity, note edits, and deletes. On conflict, display the latest row and explain who/what changed without silently replacing another person's edit. Preserve author ownership and captain authority.

**Verify:** simultaneous increments produce 3; conflicting absolute edits return a conflict; a stale delete cannot discard an intervening note/quantity change unnoticed.

### F04 — Add-to-cart has no idempotency/reconciliation contract — P1, reproduced at service level; network effect inferred

**Evidence:** `lib/sessions/basket.ts:45–79`; `components/customer-menu/useSharedOrder.ts:199–239`; `tableSessionApi.ts:5–22`.

**Trigger:** an add commits but its response is lost. There is no mutation key to ask whether that add succeeded. Repeating the service call inserts another row; this was reproduced. On the current UI, retrying against a subsequently refreshed row can instead increment it again. A queued edit to a temporary row is discarded when its real ID was never received.

**Change:** give every cart mutation a stable operation ID and return the original result on retry. Show each change as saving/saved/needs attention. Reconcile an uncertain operation by ID before allowing a new retry; never assume a network exception means the server did nothing. Keep a bounded, table/session-scoped recovery record for unsent operations.

**Verify:** lost request, lost response after commit, double tap, refresh during add, add followed immediately by +/−, and add followed by Send. The final quantity matches the guest's intent exactly once.

### F05 — Send fetches a new cart instead of sending the reviewed snapshot — P1, source

**Evidence:** `components/customer-menu/useSharedOrder.ts:261–288`; `tableSessionApi.ts:rowsToSend`; server version checks in `lib/sessions/rounds.ts:243–256`.

**Trigger:** the customer reviews one dish; another person adds/changes dishes before Send. The send handler fetches the latest cart and sends those new versions automatically. This defeats the user-facing purpose of “the list changed, review again.” Rows that have become unavailable are also filtered out automatically, so a partial order can be sent without explicit acknowledgement.

**Change:** distinguish flushing this phone's own pending edits from accepting other people's edits. Submit the exact reviewed row IDs, versions, and quote. If a refresh differs, show the difference and require another confirmation. For unavailable dishes, offer “Send these available dishes” with explicit counts and exclusions.

**Verify:** another guest adds or edits during review; one dish sells out; an own add is still pending. Never submit an unreviewed additional dish or silently omit an expected one.

### F06 — Price changes bypass cart-version review; displayed charges can disagree — P1, reproduced/source

**Evidence:** `lib/sessions/rounds.ts:86–139,255–256`; `lib/sessions/first-order.ts` acceptance pricing; `lib/sessions/basket.ts:163`; `components/customer-menu/OrderBar.ts:140,475–519`.

**Trigger:** review a 40-unit dish, change its menu price to 90, then submit the same row version. The isolated test accepted the round at 90. Basket versions track basket edits, not menu prices. First-order staff acceptance checks the owner's expected total, but does not establish the customer's consent to a changed price. Separately, the UI recomputes charge breakdowns from menu props while the running tab may retain older rates.

**Change:** return a server quote containing item prices, tab-specific charges, subtotal, rounding, total, and quote/version identity. Require that quote when sending; changed prices need customer review. Preserve accepted-line prices. Render the server's charge breakdown instead of recalculating from potentially stale menu settings.

**Verify:** price, size, tax, or service-charge changes between Add/Review/Send/Accept; the displayed and recorded totals agree or a clear re-review occurs.

### F07 — Payment recording is not atomic and does not enforce the UI's served rule — P1, source; no current production mismatch

**Evidence:** `lib/actions/payment/actions.ts:95–310`; `lib/db/pgrest.ts` uses separate pool queries; `components/order/OrderSummary.ts:46,264`; station queues filter for pending-payment orders in `lib/orders/service.ts:1060–1086`.

**Trigger:** payment insert succeeds, then the process/database connection fails before marking the order completed. Compensation is a separate best-effort delete. A payment can remain beside an unpaid order, and retry is blocked by its unique payment row. The action also does not check that all lines are served; only the button does. A stale dialog/direct action can complete a bill with outstanding dishes, which then disappear from station queues.

**Change:** one transaction locks the order, validates its version/total and service state, inserts the payment, completes the order, and closes its session. Add payment idempotency returning the existing successful receipt. Reject outstanding preparation/held submissions; if prepayment is introduced later, separate financial state from fulfillment rather than hiding paid dishes.

**Verify:** fault injection after each step, duplicate payment clicks, concurrent new round/cancellation, pending large-order request, and stale open payment dialog. Either all payment state commits once or none does. PostgreSQL's [transaction model](https://www.postgresql.org/docs/18/tutorial-transactions.html) directly supports this.

### F08 — Split-payment details are insufficiently validated on the server — P2, source

**Evidence:** `lib/actions/payment/actions.ts:148–231,387–470`.

**Trigger:** by-item splitting only requires that some selected items exist; it does not prove that allocations correspond to actual order lines and quantities. Percentage mode checks percentage sum, not that each amount matches its percentage. Frontend correctness does not protect stale or altered action payloads.

**Change:** validate a bounded, strict schema; finite positive monetary amounts; allowed banks/modes; unique participant IDs; real line IDs; exact quantity allocation; percentage/amount agreement; and a deterministic rounding remainder. Prefer integer minor units or one consistent decimal calculation. Version payment metadata edits so concurrent edits cannot overwrite each other.

**Verify:** duplicate item allocation, missing portions, foreign line IDs, repeated participants, fractional rounding, invalid numeric input, and stale bill versions. Make phone entry optional for cash unless the business has a specific operational need; the current requirement adds friction.

### F09 — Kitchen bulk cards suppress order-level special notes — P1, reproduced grouping plus source UI

**Evidence:** `lib/utils/station-queue.ts:96`; `components/station/StationScreen.ts:185–214`.

**Trigger:** two tables order the same dish/size/line note but have different order-level `special_note` values. They become one bulk group. Ordinary rows render both notes; the bulk card renders the line note only. Important preparation instructions can disappear from the cook's visible card.

**Change:** carry table/order instructions into every bulk card, or prohibit bulk grouping when instructions differ. Explicit allergy/preparation exceptions should be visible and separately acknowledged; free-text similarity must not imply the dishes are interchangeable.

**Verify:** same dish, different table-level instructions; line-level instructions; empty versus nonempty notes. Every affected table's instructions remain visible in New and Preparing.

### F10 — Preparing groups infer one action from nearby timestamps — P1, reproduced

**Evidence:** `lib/utils/station-queue.ts:98–165`.

**Trigger:** separate starts at 0, 4, and 8 seconds merge into one Preparing group because consecutive gaps are below five seconds. The test reproduced a single three-table group. “Ready all” can then finish work that was not started as one cooking run.

**Change:** persist an explicit preparation-operation/group ID for the exact lines a Start press successfully moved. Use that ID to group Preparing. Later arrivals and other cooks' presses get different IDs. Record exact moved/skipped lines for partial successes.

**Verify:** two cooks starting the same dish within a second; a slow multi-table action; new arrivals during Start; partially failed actions. Ready affects only the chosen preparation group.

### F11 — Station Undo is limited in the UI, not on the server — P2, reproduced

**Evidence:** `lib/orders/service.ts:1208–1250,1422–1459`; `lib/actions/station/actions.ts:111`; station UI `UNDO_MS = 10_000`.

**Trigger:** call station Undo five minutes after Start. It succeeds if the line is still Preparing. Status-only matching also cannot distinguish a line that moved away and later returned to the same state.

**Change:** persist action ID, actor, timestamp, and affected line versions. Undo must reference that action, be within the configured deadline, and only revert unchanged resulting versions. Keep a separate explicit owner correction action for legitimate late corrections.

**Verify:** expired undo, another cook's intervening action, status cycling back, partial bulk undo, and repeated undo. Return exact outcomes rather than unconditional success when nothing changed.

### F12 — Customer pending choices and error recovery are fragile — P2, source

**Evidence:** `useSharedOrder.ts:89,243–258,submitName`; `useTableSession.ts:refresh/run`; `tableSessionApi.ts:callApi`.

**Trigger:** a guest chooses a dish before admission, then reloads while waiting. That choice exists only in a single in-memory ref. New pre-admission selections can replace it. Initial session refresh failures retain null state with no polling backstop until a state exists. Fetches have no explicit timeout; a hanging mutation can hold the queue and Sending state.

**Change:** persist a short-lived table-scoped personal draft through admission; merge it once using mutation IDs. Provide a visible connection/saving state, retry action, bounded request timeout, and retry/backoff for initial reads. Preserve rejected/unsent choices without automatically sending them. Make returning after expiry explain what was retained and what must be reauthorized.

**Verify:** refresh while waiting, approval while offline, failed initial GET, private browsing/storage unavailable, request timeout, and rejoin after rejection/removal.

### F13 — Shared-cart authority and totals are not clear enough — P2, product/source

**Evidence:** `OrderBar.ts:529–577`; `useSharedOrder.ts`; `lib/sessions/rounds.ts:settingsOf`; `lib/sessions/table-order.ts`.

The Send button is available to all open-session members even when the backend setting allows only the captain. It then fails server-side. The main menu's quantity badge counts the phone's own rows while “Our order” is shared, and the − button chooses a particular note variant that may not be obvious. Sent totals cover customer submissions in the party chain, not necessarily all staff-added items on the payable tab.

**Change:** return explicit `canSend/canEdit/canCancel` capabilities with the session view. Label “Your quantity,” “This round,” and “Table bill” separately. Open a variant chooser when +/− could affect different notes/sizes. Show one authoritative full table bill including staff additions, while keeping attribution/privacy rules for earlier parties. If the customer view is intentionally only their own submissions, label it accordingly, never as the full bill.

**Verify:** captain-only mode, several note variants, staff-added drinks, resumed party, and an owner deliberately continuing an old unpaid tab.

### F14 — Station refreshes can arrive out of order — P2, source

**Evidence:** `components/station/StationScreen.ts:69–104`; `lib/hooks/useOrderRealtime.ts:66–100`.

Polling, SSE, reconnect, and post-action refresh can overlap. Every successful response replaces the queue; there is no request epoch/version guard as there is in the customer hook. A slower older response can temporarily restore stale lines. The staff hook also ignores the SSE `connected` event, relying on background reconciliation for missed events.

**Change:** serialize/coalesce refreshes or discard stale responses by request sequence/server revision. Refresh immediately on reconnect; display last successful sync and degraded status. Report per-line skipped quantities, including partial moves inside a table—not only fully skipped tables.

**Verify:** delay an older refresh until after a successful Start/Ready, reconnect after missed events, and mix fresh undo-protected lines with older lines in one group.

### F15 — Reset is too destructive to be the routine next-party action — P1 workflow recommendation

**Evidence:** `components/requests/TableRequests.ts:430–450`; `closeTableSession` in `lib/sessions/service.ts`.

Reset intentionally cancels the whole unpaid tab and writes it off at zero; its confirmation describes that, but also says to use it when handing the table to someone new. This is implemented policy, not an accidental deletion bug. During a rush, the label encourages clearing a table when the operator may mean only “end phone access.”

**Change:** normal flow is Pay → close party → table available. Rename destructive Reset to “Cancel and write off unpaid bill,” show the amount and preparation state, require a reason, and retain an actor audit trail. Keep “End phone access; bill remains” separate. Moving to an occupied draft must be explicit (F02).

**Verify:** normal turnover never writes off revenue; unpaid-table turnover requires a deliberate settlement/write-off decision; kitchen receives clear cancellation information instead of unexplained disappearance.

### F16 — Session reads/revocation need a concurrency review — P2, risk requiring targeted race reproduction

**Evidence:** `lib/sessions/service.ts:409–438`; `lib/sessions/basket.ts:163`; `app/api/table-session/route.ts`.

`resolveMember` reads device role/block status before acquiring the order/session locks and does not re-read the device afterward. A removal or captain reassignment committing while that request waits may leave the queued operation using the previous role. Basket/member/order reads also use separate transactions, so one response can combine different moments of state.

**Change:** after acquiring the canonical locks, revalidate device membership/role and session linkage. Produce the customer snapshot under a consistent authorization/snapshot boundary. Do not lengthen transactions with network work.

**Verify:** pause an authorized request before lock acquisition, remove/demote that guest, then release it. It must fail without writing or returning member-only data. This race was not executed in this audit; do not describe it as a demonstrated cross-tenant exploit.

### F17 — Staff read permissions are broader than station UI permissions — P2, source/policy gap

**Evidence:** `app/api/orders/stream/route.ts`; `lib/realtime/orderChanges.ts:handleNotification`; `lib/actions/order/actions.ts` reads; `lib/actions/payment/actions.ts:getPaymentHistory`.

Mutations generally have explicit role allowlists, but the shared staff order stream emits the full order row to business subscribers, and some read actions resolve a business without requiring an owner role. Hiding transactions or opposite-station information in navigation is not a server authorization rule.

**Change:** define what each role may read. Kitchen/bar should receive their queue and minimal table context; owner receives financial details; waiter receives service information and only approved bill access. Enforce those rules in reads and SSE, and revalidate role/business binding for long-lived streams. Keep super-admin operations separately audited.

**Verify:** direct calls as owner, waiter, kitchen, bar, super-admin, suspended account, and another restaurant's account. No cross-tenant exposure was demonstrated here; the identified issue is unnecessary same-business read scope.

### F18 — Scheduler health measures attempts, not successful work — P3, source

**Evidence:** `deploy/app/docker-compose.yml:tick`; `lib/jobs/tick.ts`; daily housekeeping.

The tick heartbeat is updated after failed calls as well as successful calls. “Healthy” therefore means its loop is running, even if every attempt fails. Legacy batch processing also continues although the new station design no longer uses its collection window.

**Change:** record last attempt and last successful tick separately; alert on age of successful sweep/outbox delivery, pending request age, and repeated failures. Retire unused batch machinery only after checking settings/data and rollback needs. Add explicit retention/cleanup policy for old table devices/events; monitor table-cookie accumulation without clearing another live table's membership.

**Verify:** incorrect scheduler secret, app unavailable, database error, outbox backlog, restart, and missed ticks. Business expiry remains enforced on reads, while operational failures become visible.

## 3. Recommended future flow

The goal is one clear cycle: **choose → review → send → prepare → serve → settle**. Keep initial staff approval to confirm a real party; let approved parties send later rounds without repeated staff approval, except explicit large-order holds. Keep captain admission control, but show capability and ownership clearly.

```mermaid
flowchart TD
    A[Scan QR: confirm restaurant and table] --> B[Browse and build personal draft]
    B --> C{Existing party?}
    C -->|No| D[Start shared cart as captain]
    C -->|Yes| E[Ask captain or staff to join]
    E -->|Allowed| D
    E -->|Declined or timed out| F[Keep draft; retry or ask staff]
    D --> G[Save cart changes with conflict protection]
    G --> H[Review exact dishes, notes, prices and charges]
    H --> I{Cart or price changed?}
    I -->|Yes| H
    I -->|No| J[Submit once with stable request ID]
    J --> K{First round or large-order hold?}
    K -->|Yes| L[Staff confirms exact request]
    L -->|Declined or expired| F
    F --> B
    L -->|Accepted| M[Create order lines and route to kitchen or bar]
    K -->|No| M
    M --> N[Start exact lines; assign preparation group ID]
    N --> O[Mark exact dishes ready]
    O --> P[Waiter or owner marks served]
    P -->|More dishes| G
    P --> Q[Review authoritative full table bill]
    Q --> R[Validate and record payment atomically]
    R --> S[Receipt; close party; table available]
    J -. Response lost .-> T[Reconcile same request ID before retry]
    T --> J
```

### Customer experience

- Header always identifies restaurant, table, and this phone's guest number. After a move, explain the destination and recover membership explicitly.
- Use “Add to cart” and a persistent saved/pending indicator. Show distinct unsent and sent sections so quantity changes cannot be mistaken for changes already sent to the kitchen.
- Review displays exact quantities, sizes, preparation notes, unavailable dishes, item prices, taxes/service charge, and round total. Sending refers to the reviewed snapshot.
- Waiting screen distinguishes “Waiting for table confirmation,” “Large order needs approval,” and “Connection lost—checking whether your order was received.” Show an actionable timeout and staff-help route.
- After submission, show round status, exact undo deadline, and cancellation eligibility. Preserve a visible cancellation history instead of making dishes simply vanish.
- Do not add mandatory customer accounts or payment integrations to solve these bugs. Keep name entry limited to joining/starting a party; avoid repeated entry while recovering the same operation.

### Kitchen and bar experience

- Keep New, Preparing, Ready, with station-specific routing. Provide oldest-waiting age per table even within bulk groups.
- Group compatible dishes for efficiency, but let cooks select a practical quantity/cooking run. New arrivals never silently enlarge a run already started.
- Every group retains its table allocation and all preparation exceptions. A durable group ID controls Ready and Undo.
- Support partial readiness by splitting quantity into tracked child lines or an equivalent explicit quantity model; never label all portions ready when only some are finished.
- Provide a station “Cannot prepare / ask owner” signal. The owner can retain cancellation/sold-out authority, but cooks need a fast way to raise the problem.
- Keep audible alerts, visible acknowledgement, wake lock, and polling fallback. Show stale/offline state prominently; do not imply that hearing a notification is required for an order to exist.

### Owner, waiter, and admin experience

- Owner landing view prioritizes first-order requests, ready-to-serve dishes, blocked operations, and bills needing settlement. Display overdue age without requiring repeated tab switching.
- Waiter serves and enters permitted orders; kitchen/bar prepare; owner handles money and destructive decisions. Capabilities come from the server.
- Separate normal progression from corrections. Forward preparation steps are simple; late corrections/cancellation/write-off show a reason and actor history.
- Close phone access, move party, settle bill, and write off bill are distinct actions with distinct consequences.
- Keep membership state, fulfillment state, and payment state conceptually separate. An idle phone session ending must not erase the unpaid bill or unfinished food.

## 4. Implementation direction and acceptance tests

### Minimum interface changes

| Area | Recommended contract |
|---|---|
| Cart mutation | Stable mutation ID; expected version for replacement edits; atomic deltas for step buttons; replay/result lookup |
| Customer snapshot | Session/table identity, capabilities, snapshot revision, connection freshness, authoritative quoted totals |
| Send | Reviewed row IDs/versions plus quote ID and stable request ID; explicit changed/unavailable response |
| Relocation | Server-authorized moved-session response; destination cookie recovery without unrelated-table fallback |
| Preparation | Operation/group ID, actor, moved line IDs/versions, undo deadline, exact partial outcomes |
| Payment | Strict split allocation schema, order version, idempotency key; one transaction and replayable receipt |
| Deployment | Build identity, controlled refresh/recovery, compatible assets, errors attributable to release |

Keep changes additive initially. The current order-line/legacy-JSON synchronization must remain coherent until all writers are migrated. Use existing transaction/tenant-scoping helpers rather than introducing a second parallel order system. No need to replace PostgreSQL/SSE with Redis, a broker, or WebSockets merely to fix these findings.

### Test matrix for release acceptance

| Scenario | Required result |
|---|---|
| Two phones/tab instances edit the same row | No lost increment; stale replacement gets a visible conflict |
| Add commits but response is lost | Reconcile one mutation; no duplicate row/portion |
| Another guest edits during Review | Changed review required before Send |
| Price/rates change during Review/approval | Customer-approved quote or explicit re-review; consistent totals |
| Send commits but response is lost | Retrieve the same submission; never send the next cart accidentally |
| Move T1 to T2 with captain and guests | All phones recover the same party; destination party protected |
| Remove/demote while request waits on a lock | Old authority cannot write/read member-only state |
| Separate cooks start the same dish together | Separate preparation groups remain separate |
| Bulk group has conflicting table notes | Notes stay visible; incompatible instructions not combined |
| Undo after deadline or intervening action | Rejected or exact safe partial result |
| Payment concurrent with edit/send/cancel | One validated committed result; no orphan payment |
| Outstanding dishes at settlement | Server refuses closure or an explicitly designed prepayment path preserves fulfillment |
| Staff browser survives deployment | Draft preserved, safe reload/reconciliation, no repeated missing-action loop |
| SSE drops or old response arrives late | Reconnect refresh; stale data never overwrites newer revision |
| Reset/close/expiry/next party | No leaked names/cart; unpaid bill retained except explicit write-off |
| Mobile browser/accessibility | Keyboard, focus, touch targets, keyboard-open sheet, zoom, screen reader, slow network tested |

Re-run database tests against PostgreSQL 18 to match production. Add fault-injection and multi-browser tests to the existing unit/database suite; the current 906 passing tests do not cover all client/server seams above.

### Suggested delivery order

1. **Immediate reliability:** investigate F01 release errors; repair F02 relocation; fix F07 atomic settlement and server service-state guard; make F09 instructions visible.
2. **Cart correctness:** F03/F04 mutation contracts, then F05/F06 reviewed quote submission and lost-response recovery. Ship matching frontend/backend changes together.
3. **Kitchen correctness:** F10 explicit preparation groups, F11 bounded/versioned undo, F14 refresh ordering and partial outcomes.
4. **Workflow clarity:** F12/F13 recovery and totals, F15 safer turnover, F08 split validation, F16 revocation race tests, F17 read permissions.
5. **Operations:** F18 success-based monitoring, synthetic flows, PostgreSQL-version alignment, retention and obsolete batch cleanup.

Pilot changes on an isolated test restaurant first, then one real restaurant with owner observation. Capture mutation conflicts, duplicate replays, approval timeouts, oldest pending dish, payment invariant failures, client/server build mismatches, and last successful scheduler tick. Do not declare success from container health alone.

## 5. Tools worth adding

| Tool | Purpose and recommendation |
|---|---|
| Playwright | Highest priority: multi-context customer/captain/owner/cook journeys, lost-response interception, refresh/reconnect and deployment tests. Keep traces for failed synthetic runs. [Isolation](https://playwright.dev/docs/browser-contexts), [network controls](https://playwright.dev/docs/network), [trace viewer](https://playwright.dev/docs/trace-viewer). |
| axe with Playwright | Catch missing labels, contrast and structural accessibility issues; supplement with real keyboard/mobile testing. [Official accessibility guide](https://playwright.dev/docs/accessibility-testing). |
| Sentry or an equivalent error tracker | Add release-tagged browser/server errors and selected latency traces, especially missing Server Actions and uncertain mutations. Start with error tracking; replay is optional and must exclude names, cookies, order notes and payment details. [Next.js integration](https://docs.sentry.io/platforms/javascript/guides/nextjs/). |
| Existing PostgreSQL/Vitest suite | Keep it. Add the fault/concurrency cases above and run the production major version in CI. The existing database tests provide useful coverage. |
| Small external uptime/synthetic check | Check public menu availability and last successful scheduler work. Keep write-based synthetic ordering in a dedicated non-production environment. A healthy `/api/health` alone misses broken user flows. |
| Browser developer tools | Useful for internal support: preserve network logs and inspect responsive layouts on synthetic accounts. Restaurant staff should not need to install an extension to order or operate the kitchen. |

These are recommendations only; no external monitoring service, plugin, or integration was installed in the application.

## 6. What remains unproven

- Production destructive/failure scenarios were intentionally not executed; clean aggregate data does not establish absence of race defects.
- F16 is a specific authorization timing risk requiring controlled reproduction, not a confirmed exploit.
- Missing-action errors strongly warrant release recovery work, but a correlated request/release trace is still needed to attribute individual failures and distinguish malformed traffic.
- Mobile Safari, real touch devices, authenticated rendered staff screens, screen readers, and load at peak restaurant capacity need the acceptance runs above. UI/source review is not a substitute for them.
- Payments here record staff-entered tender details. A journal/reference number is not evidence of bank-side settlement; no external bank reconciliation was audited.
- This is an end-to-end ordering audit, not a complete infrastructure penetration test or audit of every unrelated marketing/signup feature.

### Reproducing the seven additional checks

In a disposable checkout of `41ec2400e05ee2e8ce18edcadf5620725fe84cb8`, install its locked dependencies, apply `evidence/ordering-audit-reproductions.patch`, and run:

```sh
npm run test:db -- session-rounds-db stations-db session-routes-db station-queue
```

The patch adds tests prefixed `AUDIT:` to existing fixtures. It was not applied to application code in this repository. Convert these observations into desired-behavior regression tests as fixes are implemented. Never point `TEST_DATABASE_ADMIN_URL` at production: the harness creates, truncates, and drops synthetic databases.
