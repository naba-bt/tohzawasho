# Ordering flow audit — revised and triaged

Revision of [ordering-flow-audit-2026-11-24.md](ordering-flow-audit-2026-11-24.md). Same finding IDs (F01–F18) so the two documents can be read side by side. Evidence files in [evidence/](evidence/) are unchanged.

**Audience:** the developer(s) who will fix the ordering flow. **Source audited:** commit `41ec240` (on `origin/development`, not on `main`). File references below mean that commit.

## 1. What changed from the original

| Change | Why |
|---|---|
| P1 list cut from 10 findings to 4 | The original ranked everything high. Cart-concurrency items moved to P2. **This is a product-priority call, not evidence that those defects are harmless**: F03 is real, and F05b (lost-response recovery for Send) is a confirmed gap with partial mitigations (10 s send guard, state refresh). Rank it P2, and promote it to P1 if a browser test on a throttled connection shows the guest is left unsure whether the order went through. |
| Evidence relabelled (see §2) | Some "reproduced" tests only show behavior that is correct or intended. |
| F05 and the diagram corrected | Send already has a request ID and server replay. The gap is smaller than the original said. |
| F07 narrowed | The order update is already guarded on status and total. The remaining holes are narrower. |
| F01 split in two | The 409s and the missing-Server-Action errors are not shown to be the same problem. |
| Added effort, fix order and open questions | The original had no cost or sequencing guidance beyond a list. |
| Diagram simplified | 10 steps in three lanes, plus the one recovery path that matters. |

**Evidence labels used below:** *Verified* = I re-read the cited code in this revision. *Reported* = taken from the original audit, not re-checked. *Weak repro* = the saved test passes, but it does not show a defect by itself.

## 2. Findings by priority

### P1 — fix before expanding live ordering

**F09 — Kitchen bulk cards hide table-level notes** · *Verified* · effort: small
`splitBulk` groups by `menu_item_id | size_id | note` only (`lib/utils/station-queue.ts`). Per-table cards render `special_note` (`StationScreen.tsx:238`); the bulk card renders only the line note (`:214`). Two tables with different table-level instructions (for example "no chilli" and "extra chilli") become one card showing neither.
**Fix:** the bulk card must **display** every table's `special_note` next to that table's quantity. Adding `special_note` to the grouping key alone is not enough: two tables with the *same* nonempty instruction would still form a bulk card that never shows it. Acceptable alternatives: render the notes, or exclude any order with a nonempty table-level note from bulk grouping.
**Test:** different table notes; identical nonempty table notes; one empty and one nonempty. Every table's instruction is visible in New and Preparing.

**F07 — Payment is not one transaction, and ignores service state** · *Verified* · effort: small–medium
`recordPayment` (`lib/actions/payment/actions.ts`) inserts the payment, then updates the order, then deletes the payment as compensation if the update fails. The update is already conditional on `payment_status = 'pending'` and an unchanged `total`, which covers most concurrent edits. Two gaps remain: a crash between insert and update leaves a payment beside an unpaid order, and the action never checks that all lines are served (only the button does), so a stale dialog can complete a bill with dishes still in the kitchen.
**Fix:** one `withTransaction` that locks the order, checks status, total and served lines, inserts the payment and completes the order. Return the existing receipt if the payment already exists.
**Test:** fault injection between steps; duplicate clicks; payment with outstanding lines is refused.

**F02 — Moving a table strands the customer's cookie** · *Verified* (source) · effort: medium
The cookie is named `tzs_table_<tableId>`. `tableCookie()` (`lib/sessions/http.ts`) only accepts it if `device.table_id` equals the table being viewed. After staff move an order T1→T2 the database moves the device, but the phone's cookie is still named for T1. T1 rejects it (device now on T2) and T2 never looks under T1's name, so the guest sees no session on either menu.
**Fix:** when a cookie-holder requests T1 and their device now belongs to T2, return an explicit "your party moved to T2" result and set the T2 cookie for that phone. Only do this for a valid cookie holder, never for an arbitrary QR scanner.
Also: the move trigger currently closes any draft or awaiting session at the destination without asking. Require an explicit staff decision when the destination is occupied.
**Test:** captain and guest phones, old and new QR, occupied destination, refresh.

**F01 — Staff screens fail around deployments** · *Reported (log counts only)* · effort: investigate first
The original found 688 "missing Server Action" errors and 549 HTTP 409s on `/owner-dashboard/order` in one day.
- *Correction to an earlier draft:* it said a stale action ID would not normally return 409. That was wrong. The Next.js action handler returns **409** for a well-formed but unrecognized action ID (`getUnrecognizedActionStatusCode` in `next/dist/server/app-render/action-handler.js`, checked in the installed 16.4.6, and the same behaviour was reported for the deployed 16.4.2). The customer API's `statusFor()` is unrelated to staff-page POSTs. So deployment mismatch is a supported explanation for both the 409s and the missing-action errors.
- Still unproven: that *every* logged error is a deploy mismatch. Correlating individual requests to a release is not done.
**First step:** tag logs with the build/release ID so errors can be attributed, then handle deployment skew: check the installed Next docs in `node_modules/next/dist/docs/` for deployment IDs (AGENTS.md warns this version differs from older docs), show "an update is ready" on staff screens, and keep unsent drafts across the reload.

### P2 — next iteration

| ID | Problem | Status / correction | Fix direction |
|---|---|---|---|
| F10 | "Preparing" groups merge starts that are chained within 5 s of each other (0, 4, 8 s → one group), so "Ready all" can finish work not started together | *Verified.* Needs a migration | Store a preparation-group ID on the lines each Start press moved; group by it |
| F05 | Send re-fetches the cart and sends whatever is there, defeating the server's version check | *Verified.* Send **already** has `clientRequestId`, replay, and a key tied to the row set (`nextRequestKey`), but see **F05b** below: recovery from a lost response is broken by the re-fetch | Send the rows and versions the guest reviewed; if the server cart differs, show the difference and ask again. Unavailable dishes: offer "send the available ones" explicitly |
| F05b | **Lost-response recovery for Send.** After a send that committed but was never acknowledged, retry first GETs the basket. Those rows are now consumed, so the basket is empty and the user sees "nothing to send", or it holds another round and gets a *new* request ID | *Verified in `send()` and by a DB test* (see §9). Mitigations that exist: a 10 s minimum between sends (`too_fast`) blocks an accidental next-cart send for 10 s only, and the user sees "There is nothing to send yet. Please add a dish." for an order that actually went through. Not browser-tested: a state poll or SSE refresh may show the sent round and soften the impact | Keep the original submission (request ID and reviewed rows) until acknowledged. On retry, reconcile that request ID first and show its result. Only then allow a new send |
| F15 | "Reset" removes every order on the table ("nothing is charged") and its dialog says "Use it when the table is handed to someone new" | *Verified* (`TableRequests.tsx`). Policy, not a bug. A separate **Close** button already exists: it signs phones out and leaves the bill unchanged | Rename Reset to "Cancel and write off unpaid bill", show the amount at stake, require a reason, and drop the "handed to someone new" wording. Close stays as is |
| F13 | Send is shown to all members even when only the captain may send; quantity badge and totals mix personal and shared scopes | *Reported* | Return `canSend/canEdit/canCancel` from the server; label "your quantity / this round / table bill" |
| F11 | Station Undo is time-limited only in the UI; the server accepts it 5 minutes later | *Reported;* repro test is valid | Enforce the deadline on the server; tie Undo to the action and line versions |
| F14 | Station refreshes (poll, SSE, post-action) can arrive out of order and show stale lines | *Reported* | Sequence number or server revision; discard older responses |
| F03 | Stale absolute quantity edits can overwrite each other | *Supported by UI + server together.* `changeQty` in `useSharedOrder.ts` PATCHes the absolute quantity computed from local state, and the server applies it without a version check, so two tabs both at 1 pressing + give 2, not 3. The saved DB test is a weak repro by itself; a browser repro would make it conclusive | Cheap version: optional `expectedVersion` on PATCH/DELETE, and +/− sent as deltas. Skip full mutation-ID machinery for now |
| F04 | A lost add-response can lead to a duplicate row | *Test is weak* (two adds → two rows is by design, "two portions are two rows on purpose"). Automatic client retry is **not** required for the risk: a customer who sees an uncertain failure and taps Add again creates the same duplicate. The lost-response scenario itself still needs a test | Optional idempotency key on add, and a visible saving/saved/failed state so a user can tell whether to tap again. Treat the priority as a product decision, not as evidence of harmlessness |
| F06 | Price change between review and send is accepted at the new price | *Verified in source; test is weak.* `linesFor` re-prices every line at send time, which is normal. The server already keeps a running tab's rates (`ratesFor`), so only the customer **display** can disagree: `OrderBar` computes charges from the restaurant's *current* rates, so a rate change mid-tab can show a different total from the one billed. The gap is customer consent plus that display | Return the server's quote on review. At send, compare the reviewed **items, quantities, unit prices and charge breakdown**, not just the total, because individual changes can offset each other. Re-review on any difference |
| F12 | A dish chosen before admission lives in memory only; no timeout on requests | *Reported* | Persist a short-lived draft per table; add request timeouts and a retry state |
| F08 | Split payment payloads are validated loosely on the server | *Reported* | Strict schema: real line IDs, exact quantities, percentage/amount agreement |

### P3 — hardening

- **F16** Role and membership are read before the session locks are taken. Specific race, *not executed*, not a demonstrated exploit. Revalidate after locking.
- **F17** Same-business staff reads (order stream, payment history) are broader than the UI shows. No cross-tenant exposure was found. Define role read scopes.
- **F18** Scheduler heartbeat updates on failed attempts too, so "healthy" means "loop running". Record last *successful* tick and alert on its age.

## 3. Recommended flow

Customer, kitchen and owner each have their own lane. Corrections to the original flow: Send already uses a request ID, but recovery must reconcile the *original* submission rather than re-reading the basket (F05b), so the lost-response path applies to every round, not only the first; the owner lane carries the write-off and "kitchen can't make it" paths the original omitted.

```mermaid
flowchart LR
    subgraph C[Customer]
        direction TB
        C1[Scan table QR] --> C2[Pick dishes in shared cart]
        C2 --> C3[Review exact dishes and total]
        C3 --> C4[Send]
    end
    subgraph K[Kitchen / bar]
        direction TB
        K1[New] --> K2[Start: one group ID per press]
        K2 --> K3[Ready]
    end
    subgraph O[Owner / waiter]
        direction TB
        O1[Confirm first order]
        O3[Serve] --> O4[Take payment: one transaction]
        O4 --> O5[Close party, table free]
        O6[Cannot make a dish?<br/>Cancel or sold out] --> C2
    end
    C4 -->|first order| O1
    C4 -->|later rounds| K1
    O1 --> K1
    K3 --> O3
    O3 -->|more dishes| C2
    K1 -.-> O6
    C4 -.->|response lost| C3
```

Reading it: the happy path is Scan → Pick → Review → Send → (owner confirms the first order only) → Kitchen New → Start → Ready → Serve → Pay → Close. Dotted lines are the two recovery paths: the customer re-checks the same request ID after a lost response, and the kitchen raises "cannot make it" to the owner.

## 4. Suggested order of work

1. **Quick wins (days):** F09, F07, and start the F01 409 investigation.
2. **Then:** F02 (cookie recovery on move), F05 + F05b (send the reviewed rows; reconcile the original submission after a lost response), F10 (group IDs + migration), F15 (rename Reset).
3. **Later:** F13, F11, F14, F12, F08, and the cheap versions of F03/F04/F06.
4. **Only if time allows:** F16–F18.
5. Ship matching frontend and backend changes together for F02, F05 and F10.

## 5. Tools

| Tool | Verdict |
|---|---|
| Playwright (multi-context) | **Add first.** It is the only way to cover two-phone and kitchen-plus-owner scenarios, lost responses and refreshes |
| Sentry or similar, release-tagged | Add. Exclude names, cookies, notes and payment details from any session replay |
| Uptime/synthetic check | Worth it for the public menu and last successful scheduler tick; `/api/health` alone is not enough |
| axe via Playwright | Low priority; useful once Playwright exists |
| Existing Vitest + PostgreSQL suite | Keep. Run it against PostgreSQL 18 to match production (it currently uses 17) |
| Redis, message broker, WebSockets | **Not needed** for any finding here |

## 6. Open questions to settle before building

1. Can the 409s be attributed to specific releases? Tag logs with the build ID. (decides how much of F01 is deploy skew)
2. How often do customers see uncertain add/send failures on real phones? (decides F04/F05b priority)
3. Is "Send sends the whole shared list" intended product behavior, or should each guest send only their own rows? (decides how big F05 is)
4. Should the owner be able to take payment while dishes are unserved (for example pay-first customers)? If yes, F07 needs a separate payment state instead of a served-lines refusal.

## 7. What is still unproven

Same as the original §6, plus: the F16 race was not executed; authenticated customer, kitchen and admin screens were not driven in a browser; admin areas (menu and table management) and cookie/session expiry were not audited in depth; real-device and accessibility testing was not done. Production log counts and the 502s (F01, original §1 "Production observations") were **not** re-checked: no production access was used in the verification pass in §9.

## 8. Handling the evidence patch

[ordering-audit-reproductions.patch](evidence/ordering-audit-reproductions.patch) asserts the **buggy** behavior, so each test will fail as soon as its bug is fixed. Do not merge it as-is. It applies cleanly to `development` at `55d5aed` (checked with `git apply --check`), and nothing in CI applies it. When fixing a finding, invert that test to assert the desired behavior, or mark it `it.fails` until then. Three of the seven tests (F03, F04, F06, see §2) do not demonstrate the defect on their own. Rewrite them around the real failure: F03 as two clients each sending + from quantity 1, F04 as a committed add with a lost response, F06 as a changed reviewed breakdown.

## 9. Verification record (second pass, 24 Nov 2026)

Independent re-check of this revision, done in an isolated copy of commit `41ec240` (installed with `npm ci`, outside this repository). No production system was contacted.

### Tests run

| Run | Result |
|---|---|
| Unit suite, unmodified | 475 passed, 431 skipped (matches the original audit) |
| DB suite on Postgres 17 (the project's harness), unmodified + original 7-test patch | 436 passed (431 + 5 DB audit tests) |
| Station-queue unit tests with the patch (2 audit tests: F09 grouping, F10 chaining) | 20 passed |
| **DB suite on Postgres 18** (production's major version; harness image changed in the scratch copy only) | 436 passed, then **437 passed** with the F05b test added |
| Unit suite with patch + F05b | 477 passed, 437 skipped |

The audit patch's tests all pass, which means each reproduced the behavior it describes. Postgres 18 compatibility of the existing DB suite is now confirmed. The original audit left it as a to-do.

### New test: F05b
[f05b-lost-response.test-snippet.ts.txt](evidence/f05b-lost-response.test-snippet.ts.txt). After a committed send, the basket re-read is empty; resending with the original key and **empty** rows returns `nothing_to_send`; the server replays correctly if given the original rows and key; and a later add produces a **new** submission, but only after the 10 s `too_fast` guard expires (the first attempt returns `too_fast`).

### Findings re-verified against source

| Finding | Result |
|---|---|
| F01 | Confirmed: no deployment ID or action-key config in `next.config.ts`, `Dockerfile` or `deploy/`. Next's 409 for unknown action IDs confirmed in the installed 16.4.6. Production log counts **not** re-checked |
| F02 | Confirmed: `orders_move_session_with_table` moves devices to the new table and silently closes any draft/awaiting/open session at the destination; `tableCookie()` needs the cookie named for the viewed table |
| F03 | Confirmed: `changeQty` PATCHes absolute quantities from local state; server applies without a version check |
| F04 | Confirmed: add has no idempotency key. Test is weak; the lost-response case is untested |
| F05 / F05b | Confirmed (see above) |
| F06 | Confirmed with the nuance in §2: server keeps the tab's rates; only the customer display can differ |
| F07 | Confirmed: payment insert, order update and compensating delete are separate calls; no served-lines check in the action **or** the database, only `disabled={!allServed}` in `OrderSummary.tsx` |
| F08 | Confirmed: by-item mode only requires that some item is selected; percentage mode checks only that percentages total 100; phone number required for all methods including Cash |
| F09 | Confirmed by source and by the passing audit test |
| F10 | Confirmed by source and by the passing audit test |
| F11 | Confirmed: `undoStationTicket` has no time check; the 10 s limit is UI-only |
| F12 | Confirmed: a single `pending` ref; `callApi` has no timeout or abort signal |
| F13 | Confirmed: `who_can_send` is enforced server-side (`rounds.ts:218`) and the UI only learns it from a `not_captain` error |
| F14 | Confirmed: `refresh()` replaces the queue unconditionally; no sequence guard (it does refresh on the browser `online` event) |
| F15 | Confirmed; a separate Close action already exists |
| F16 | Confirmed as written: the device row is read before the locks and not re-read. **Race not executed** |
| F17 | Confirmed: the SSE stream and `getPaymentHistory` scope by business only, with no role check |
| F18 | Confirmed, and deliberate: the compose file says the heartbeat is written "after every attempt (answered or not)" |

### Document defects found and fixed in this pass
- The diagram had an edge `Confirm first order → Serve` that skipped the kitchen. Removed. The diagram now parses with Mermaid 11 (checked against a bad-input control); it was **not** rendered visually.
- F05b's severity was overstated. It is now P2 with a stated promotion condition.
- F15 now notes that a separate Close action already exists.
- F06 now says the server already keeps a running tab's rates.
- §7 no longer implies the carried-over findings were all unverified.
