# Owner dashboard: audit and improvement plan

2026-11-24, branch `ui_redesign/User_Menu` (synced with `development` at `41ec240`).
Checked in the running app (dev seed, The Old Factory) at desktop (1280px) and phone (375px), plus the
source under `app/owner-dashboard/**` and the components it uses. Three lenses:

- **Impeccable critique**: Nielsen heuristics, cognitive load, personas, plus its automated detector
  (`impeccable detect`) and in-page overlay.
- **UI/UX Pro Max**: accessibility, 44px touch targets, layout and responsiveness, type and colour tokens,
  forms and feedback, navigation, charts.
- **Taste**: one system, equal content edges, one button style with hover/press feedback, real icons,
  plain copy (nouns in headings, verb + object on buttons).

Theme stays as it is: copper `#C78853`, off-white `#FBFEF9`, near-black `#040403`, Poppins. This plan
changes how the theme is applied, not the theme.

---

## 1. Verdict

**Score: 21/40 (Acceptable: significant improvements needed).**

| # | Heuristic | Score | Key issue |
|---|---|---|---|
| 1 | Visibility of system status | 2 | Switching the dashboard period shows no loading state and relabels the old data; skeletons are invisible |
| 2 | Match with the real world | 3 | Nu., GST, mBoB right; but a `$` icon for revenue, US date inputs, "1 people", "Employee Management" |
| 3 | User control and freedom | 2 | Back from Add Order silently drops the cart; custom dialogs ignore Escape |
| 4 | Consistency and standards | 1 | Nav, breadcrumb and page title disagree on 5 of 6 pages; three button implementations, two dialog systems, four different content edges |
| 5 | Error prevention | 2 | Good confirms on delete table / remove staff; Replace QR's danger button renders unstyled; payment-QR Remove has no confirm |
| 6 | Recognition rather than recall | 2 | Adding an order means typing dish names from memory; Settings, Guide, Setup hidden in the account menu |
| 7 | Flexibility and efficiency | 2 | "Serve all ready" exists; no item search in the menu, no quick sold-out |
| 8 | Aesthetic and minimalist design | 2 | Clean layout but no hierarchy (secondary text renders as body text); "Low performers" lists 0-sold dishes |
| 9 | Error recovery | 2 | Toasts and Retry exist; menu setup uses 23 native `alert()` calls; analytics errors only go to the console |
| 10 | Help and documentation | 3 | Guide and Setup pages are good and plain, but not in the nav |

**Design specificity:** a generic shadcn admin with a copper accent. The care has gone into behaviour
(realtime orders, bell, wake lock, Serve all with Undo, consequence copy on destructive actions) and
not yet into the visual layer.

**What's working**
1. Realtime order handling: de-duplicated notifications, sound, wake lock, reconnect banner, idempotent
   submits, "Serve all ready" with a 10-second Undo.
2. Destructive-action copy: delete table, remove staff and log out say plainly what will happen
   ("Past orders are kept", "will immediately lose access").
3. The Guide and Setup pages: plain, task-ordered, printable, using the real controls.

---

## 2. The root cause behind a third of the findings

`tailwind.config.ts` (Tailwind 3.4) maps only `primary`, `copper`, `screen`, `text`, `background`,
`foreground`, `border` and `sidebar`. None of shadcn's colour keys are mapped: `muted`,
`muted-foreground`, `accent`, `secondary`, `destructive`, `ring`, `popover`, `card`, `input`,
`primary-foreground`. Tailwind therefore never generates `text-muted-foreground`, `bg-muted`,
`bg-destructive`, `ring-ring`, `bg-popover`, `border-input` and the rest. The CSS variables exist in
`app/globals.css`; nothing reads them.

Visible results:
- **Secondary text is the same colour as body text.** Every `text-muted-foreground` renders near-black, so
  pages have no hierarchy.
- **Loading skeletons are invisible** (`bg-muted`).
- **Destructive buttons are colourless.** The Replace QR confirm looks weaker than Cancel.
- **Some controls look broken:**
  - ghost and outline hovers do nothing
  - the tab list has no track
  - the chart tooltip has no background
  - focus rings fall back to a faint 1px blue
- **Text on copper is mixed:** `text-primary-foreground` shows near-black on copper in some places (Setup step numbers,
  "Open the guide") while other buttons are white on copper.

Separately, `app/globals.css:34` still sets `body { font-family: Arial }`, so Poppins is loaded but every
page renders in Arial (detector: "overused font, 100% of text").

Fixing both is a small code change with a large visual diff, so it goes first, in its own PR.

---

## 3. Status of the November audit (`docs/ui-audit.md`)

| Item | Status | Evidence |
|---|---|---|
| F1 one copper | Partly fixed | Copper scale exists; owner dashboard uses `copper-*` 0 times (only the customer menu adopted it); 46 hard-coded `#CD8B65` remain outside owner scope |
| F2 copper contrast | Open | White on `#C78853` is 2.97:1 on every primary button, active tab and active nav item; `copper-700` (4.68:1) unused here |
| F3 Poppins not shown | Open | `globals.css:34` Arial rule still there |
| F4 shadcn tokens | Open, worse than thought | Tokens stock zinc and the utilities aren't generated (section 2) |
| F5 disabled style | Open | Disabled = faded copper, 1.65:1 (Paid, Apply, Save, Add Table) |
| O1 chart backwards | Open | `dashboard-client.tsx:454-460` sorts then `.reverse()`; chart scrolls sideways |
| O2 Add Order search-only | Open | `AddOrderPanel.tsx:272` |
| O3 `$` icon | Open | `DollarSign`, `dashboard-client.tsx:17,355` |
| O4 phone tabs / KPIs | Open | Tabs `grid-cols-3` wrap 3 + 2 at 24px tall; KPIs one per row; page 2,299px tall on phone |
| O5 tables actions | Partly fixed | Buttons now 54x40 with labels, delete confirms, tips in `<details>`; still icon-only, no status/seats, Replace QR styling broken |
| O6 Paid reason | Open | 12px caption, `OrderSummary.tsx:262-276` |
| O7 naming | Open | Staff / Employee Management; Orders / Order Management; Menu Setup / Menu Management; Tables / Table Management; Transactions / Transaction History |
| O8 Settings in nav | Open | `app-sidebar.tsx:15-22`; Settings capped at `max-w-lg` |
| O9 transactions counter / date | Open | Bordered chip; native date input `TransactionsTable.tsx:259` |
| O10 sidebar toggle | Open | 28x28 |

---

## 4. Findings by page

Severity: **P0** blocks the task, **P1** major difficulty, **P2** annoyance with a workaround, **P3** polish.

### Whole dashboard (layout, sidebar, header)
- P1: Tokens and font (section 2).
- P1: Contrast.
  - White on copper: 2.97:1.
  - Copper text on white: 2.97:1.
  - Copper on the `primary/10` tint: 2.69:1.
  - Avatar initials: 2.59:1.
  - Disabled buttons: 1.65:1.
  - Guide's orange "Start": 2.8:1.
  - Green "Ready": 3.3:1.
- P2: Names differ between nav, breadcrumb and H1 (O7). H1 is 24px on some pages and 30px on others.
  Dashboard uses an h2 as its title, Profile has no h1, and the Tables h1 contains the count badge.
- P2: Content edges land at x = 272, 280, 437 and 452 depending on the page. Padding is `p-6` on Orders,
  Staff, Transactions and Menu, `p-4` on Tables and Settings, `p-2 sm:p-4 pt-0` on Dashboard, and a centred
  `max-w` on Guide and Setup.
- P2: Three button implementations: `ui/shadcn-button.tsx`, `ui/Button.tsx` and raw
  `<button className="bg-primary">`. There's also an ad-hoc `bg-red-600` in `ConfirmDialog.tsx:54`.
  Default heights are 46px vs `h-9`, and the active tab uses `scale-105`.
- P2: Two dialog systems. Radix is used for Add Staff, QR and Log out. Hand-made portals (`ConfirmDialog`,
  `PaymentDialog`) have no `role="dialog"`, no Escape and no focus trap.
- P2: Breadcrumb root "Owner Dashboard" links to `/owner-dashboard`, which is a 404 (there's no `page.tsx`).
- P2: Nav items are nested `<a><li><button>` (`nav-main.tsx:80-95`): invalid HTML and two tab stops per item.
- P2: Settings, Guide and Setup are only in the account menu (O8). The sidebar toggle is 28x28 (O10).
- P3: The "Owner Dashboard" group label repeats the breadcrumb.
- Test note: each page holds long-lived SSE streams (`/api/orders/stream`, `/api/analytics/dashboard/stream`).
  With several tabs open on localhost, the browser's per-host connection pool fills up and new pages hang.
  This matters for multi-tab testing and for owners who open several tabs.

### Dashboard
- P1: Changing the period keeps the old data and relabels it with the new period. Month showed 13 bars all
  labelled "Nov 24"; Year showed 13 labelled "Nov" (`dashboard-client.tsx:499-518`). There's no loading or
  error state, and errors only go to `console.error` (`:158-160`).
- P1: Chart runs right to left and scrolls sideways (O1). Hour labels are 10px on phone.
- P2: The four KPIs carry no comparison. GST and service charge get the same weight as revenue, and the card
  uses a `$` icon (O3).
- P2: Period tabs wrap 3 + 2 at 24px tall on phone, and the KPIs stack one per row (O4).
- P2: "Low performers" lists ten dishes with 0 sold, alphabetically.
- P2: Custom range uses native mm/dd/yyyy inputs and blanks the page to one sentence.
- P3: `peakHoursData.sort` mutates state (line 610).

### Orders
- P1: Add Order is a search box only (O2). With a 40–80 dish menu during a rush, staff type from memory.
- P1: Back from Add Order discards the cart without asking (`order-client.tsx:726`).
- P2: The "Paid" button is faded copper and its reason is a 12px caption (O6).
- P2: Targets are too small: Switch table is 24x24 on phone (`TableAccordionList.tsx:129`), and quantity
  +/- and delete are 28px (`OrderItemRow.tsx:133-159`).
- P2: `PaymentDialog.tsx:431` is a hand-made overlay with no role, no Escape, and labels not linked to inputs.
- P2: The status select is announced only as "Status" (`ItemStatusDropdown.tsx:195`).
- P3: The unread badge uses a continuous `animate-bounce` at 10px (`TableAccordionList.tsx:174`,
  `TableGridView.tsx:176`; detector `bounce-easing`).

### Tables
- P1: The Replace QR confirm button is unstyled: transparent background, near-black text
  (`tableCard.tsx:385-398`). It's the highest-stakes action on the page, because it kills every printed
  sticker.
- P2: Actions are icon-only, Delete sits right next to Edit, and cards show no status or seats.
- P2: `floating-label-input.tsx` has a label with no `htmlFor`.
- P3: The QR dialog Close button is 15x15.

### Menu setup
- P1: 23 native `alert()` calls handle validation and save errors (`categoryCard.tsx:234-671`).
- P1: 22 icon buttons have no accessible name (11 chevrons, 11 ⋮), plus unnamed edit/trash buttons on every
  item. The category header is a clickable `div` with no keyboard access, and its "=" glyph renders at 2.69:1.
- P2: There's no item search. To mark the momos sold out mid-service, the owner has to know the category,
  expand it and find the dish.
- P2: Prices show in mixed formats ("Nu. 150 - 200" vs "Can: Nu.150"). The add-item form's labels aren't
  linked to inputs, and the open draft counts towards "6 items".
- P2: At 375px, 26 of 26 targets are under 44px. The search placeholder is 2.5:1.

### Staff
- P1: On a phone the whole page scrolls sideways (document 546px wide at 375). The table has
  `min-w-[560px]`, and its `sr-only` labels escape the scroll container because the wrapper at
  `employee-client.tsx:122` isn't `relative`.
- P2: The "2 accounts" pill is green, so it reads as a status. Edit/Remove are 32px icons. The Add Staff
  inputs aren't programmatically labelled.

### Transactions
- P2: The table is 860px wide inside a 325px container on phone.
- P2: "1 people". The counter is styled like a button, and the native date input has no label (O9).
- P3: Detector `side-tab` on the expanded row (`TransactionsTable.tsx:351,424`) is a false positive. It
  marks the open row; keep it.

### Settings
- P2: Not in the nav. The page is capped at `max-w-lg` (O8), and its subtitle says "Configure tax rates" for
  a page with 5 sections.
- P2: Three separate Save buttons plus instant switches, so it's unclear what's saved when.
- P2: The bar switch is a native checkbox at 36x20. Payment-QR Remove has no confirm.

### Profile
- P2: The whole form renders twice, once with `lg:hidden` and once with `hidden lg:block`, in
  `profile-client.tsx`.
- P2: The background is `bg-gray-50`, not `#FBFEF9`. There's no h1; loading is a spinner.
- P2: Opening time is a native select with 48 options. Seven fields have no programmatic label, and the
  locate button is 24x24 with no name.

### Guide and Setup
- Strengths, keep.
- P2: The Guide says "Orange = needs you" while every routine primary button is copper-orange.
- P2: Setup step numbers and "Open the guide" render near-black on copper, because
  `text-primary-foreground` is undefined.
- P3: The three-column colour legend is cramped at 375px.

---

## 5. Personas

**Pema, the owner, on a phone during the dinner rush**
- Types dish names to add an order.
- Hits 28px +/- buttons.
- Taps Back by mistake and loses the cart.
- Sees a faded "Paid" with a 12px reason.
- Needs three taps and a memory of categories to mark a dish sold out.
- The sidebar toggle is 28px.

**Sam, using a screen reader or keyboard**
- Category headers can't be reached.
- 22 buttons have no name.
- The status select announces only "Status".
- The payment and confirm dialogs neither trap focus nor close on Escape.
- Nav items have two tab stops each.

**Jordan, a new owner**
- The best onboarding (Setup, Guide) is hidden in the account menu.
- The breadcrumb root leads to a 404.
- Every page title differs from its nav label.
- The first dashboard view is zeros plus an alphabetical list of "0 sold" dishes.

---

## 6. The plan

Six phases, each one or more PRs on a `ui_redesign/<feature>` branch into `ui_redesign/main` (Kinley and
Hemanth review), then `development`. Effort: **S** about half a day, **M** 1–2 days, **L** 3–5 days.
Phases 2–5 can run in parallel once Phase 1 has merged. Phase 1 changes the look of every page, so
everything else should be built on top of it.

### Phase 1: Foundations (one PR, reviewed as a visual diff). Effort M.

Goal: the system works, so later fixes don't fight it.

1. **Map shadcn's colour keys in `tailwind.config.ts`.** Add `muted`, `muted-foreground`, `accent`,
   `accent-foreground`, `secondary`, `secondary-foreground`, `destructive`, `destructive-foreground`, `card`,
   `card-foreground`, `popover`, `popover-foreground`, `input`, `ring` and `primary-foreground`, each as
   `hsl(var(--x))`.
2. **Point the shadcn variables at the copper scale in `app/globals.css`.**
   - `--primary` → copper-700 `#A26635` for button fills and text (4.68:1 with white).
   - `--ring` → copper-500.
   - `--accent` → copper-50.
   - `--muted-foreground` → a warm gray at 4.5:1 or better on `#FBFEF9`.
   - Keep Tailwind `primary` as `#C78853` for brand fills that don't carry text (active-nav marker, chart
     bars, icons). Add `primary-strong` (copper-700) for anything carrying text or white text.
3. **Fonts.** Delete `body { font-family: Arial }` (`globals.css:34`), set `font-sans` to `var(--font-poppins)`,
   and drop the unused Geist.
4. **Disabled style.** Neutral `bg-gray-100 text-gray-500` with `cursor-not-allowed`; no faded copper.
5. **Focus ring.** A 2px `ring-ring ring-offset-2` on all interactive elements.
6. **One button.** Keep `ui/shadcn-button.tsx` and give it variants `default` (copper-700), `outline`,
   `ghost`, `destructive` (red-600, white text) and `link`, with sizes `sm` 36px, `default` 44px and `icon`
   44x44. Hover darkens one step; active presses (`translate-y-px`). Migrate `ui/Button.tsx` and the raw
   `<button className="bg-primary">` usages to it, then delete `ui/Button.tsx`. Remove `scale-105` on the
   active tab.
7. **One dialog.** Rebuild `ConfirmDialog` and `PaymentDialog` on the Radix `Dialog`/`AlertDialog`, which
   brings role, Escape, focus trap and scroll lock. Confirm buttons use `destructive` when the action is
   destructive.

Acceptance:
- `text-muted-foreground`, `bg-muted`, `bg-destructive` and `ring-ring` exist in the built CSS.
- The body computes to Poppins.
- Every primary button is 4.5:1 or better.
- The Replace QR confirm is red.
- Escape closes every dialog.
- A before/after screenshot set of all 10 routes is attached to the PR.

### Phase 2: Shell and navigation. Effort M.

1. **`PageHeader` component** (`components/owner-nav/page-header.tsx`). One h1 at a fixed size (24px, 600),
   an optional one-line description in `text-muted-foreground`, and an actions slot on the right. Counts go
   beside the title, not inside the h1. Use it on all 10 pages.
2. **`PageShell` component.** The same padding on every page (`px-4 sm:px-6 py-6`) and a `max-w-6xl` left
   edge for all data pages. Guide and Setup keep a narrower reading width, but start at the same left edge.
3. **One name per page, used in nav, breadcrumb and H1:**
   - Dashboard
   - Orders
   - Tables
   - Menu
   - Staff
   - Transactions
   - Settings
   - Profile
   - Guide
   - Setup

   URLs can stay as they are. Later, optionally add redirects `/employee` → `/staff` and `/order` →
   `/orders`.
4. **Sidebar.**
   - Groups: "Service" (Orders, Tables), "Business" (Dashboard, Menu, Staff, Transactions) and "Restaurant"
     (Settings, Profile).
   - Guide and Setup go in a small "Help" group at the bottom; while Setup is incomplete it shows a progress
     dot.
   - Fix `nav-main.tsx` so each item is a single `<a>` inside an `<li>`.
   - Make the toggle 44x44.
   - Drop the "Owner Dashboard" group label.
5. **Breadcrumb.** Add `app/owner-dashboard/page.tsx` redirecting to `/owner-dashboard/dashboard`, or drop the
   root crumb.
6. **Home during service (open decision, see Questions).** Consider making Orders the landing page while the
   restaurant is open.

Acceptance:
- Nav label = breadcrumb = H1 on every page.
- The content left edge is identical on all 10 routes.
- Each nav item is one tab stop.
- No 404 from the breadcrumb.

### Phase 3: Service-critical flows (Orders and Menu). Effort L.

1. **Add Order as a tappable menu (O2).**
   - Search at the top.
   - Sticky category chips.
   - A grid of dish tiles: name, price and a sold-out state, at least 64px tall.
   - Tapping a tile adds 1; tapping again adds more.
   - The running order sits on the right on desktop and in a bottom sheet on phone, with a 44px stepper.
   - Reuse the customer menu's category-chip pattern so staff and guests see the same structure.
   - Files: `components/order/AddOrderPanel.tsx`, new `components/order/MenuPicker.tsx`.
2. **Guard the cart.** Back or close with items in the cart asks "Discard 3 items?"; the destructive action
   is labelled "Discard" (`order-client.tsx:726`).
3. **Paid (O6).**
   - Disabled Paid uses the neutral disabled style, with the reason inline beside it: an icon plus
     "3 items not served yet", at 14px.
   - Tapping the reason scrolls to those items, or offers "Serve all and take payment".
4. **Targets.** Switch table, quantity +/- and delete go to at least 44x44 on phone (`TableAccordionList.tsx:129`,
   `OrderItemRow.tsx:133-159`).
5. **Status select label.** `aria-label="Status for Ema Datshi, currently Preparing"`
   (`ItemStatusDropdown.tsx:195`).
6. **Unread badge.** Replace `animate-bounce` with a single pulse when the count changes; respect
   `prefers-reduced-motion`; 12px minimum text.
7. **Menu setup.**
   - Replace all `alert()` calls with inline field errors and a toast on save failure
     (`categoryCard.tsx:234-671`).
   - Make the category header a `<button aria-expanded>`. Name every icon button ("Expand Starters",
     "More actions for Starters", "Edit Momo", "Delete Momo").
   - Make the drag handle a proper grip icon with an accessible name.
   - Add item search across all categories. Results show the sold-out toggle inline.
   - Add a "Sold out today" quick list at the top, with one tap to restore.
   - Use one price format: `Nu. 150`, and `Nu. 150–200` for ranges. Link the add-item form's labels to their
     inputs (`htmlFor`/`id`), and stop counting the open draft in the item count.

Acceptance:
- On a phone, a 5-item order takes 5–8 taps with no typing.
- A dish can be marked sold out in 2 taps from the menu page.
- 0 unnamed buttons (detector plus a manual check).
- No `alert(` in `components/menu-setup`.

### Phase 4: Dashboard. Effort M.

1. **Period switching.**
   - Store the loaded period together with its data.
   - While fetching, keep the old data dimmed (`opacity-50`) under a small "Loading week…" status, and use
     `aria-busy`.
   - On error, show an inline banner with Retry.
   - Labels always come from the data's own period, never the requested one (`dashboard-client.tsx:499-518`).
2. **Revenue chart (O1).**
   - Chronological, left to right: remove `.reverse()` (`:454-460`).
   - Show opening hours only, taken from the restaurant's hours.
   - Fit the card with no horizontal scroll, and use 12px axis labels.
   - The tooltip gets a real background now that `bg-popover` exists.
   - Don't mutate state in `peakHoursData.sort` (`:610`); copy the array first.
3. **KPIs.**
   - Lead with Revenue (with a change against the same day last week), Orders, Average bill, and "Open
     tables / unpaid".
   - Move GST and service charge into a quieter "Collected for tax" row.
   - Replace the `DollarSign` icon with `Banknote` or a "Nu." glyph (O3).
   - On phone, use a 2x2 grid (O4).
4. **Period control.** One scrollable segmented control (Today, Week, Month, Year, Custom) at 44px tall.
   Custom opens a shadcn date-range picker in a popover, with dates shown as "24 Nov 2026", and the page
   doesn't blank.
5. **Best sellers / low performers.**
   - Rank only dishes that sold, and show quantity and revenue.
   - "Not sold this period (n)" becomes a collapsed list.
   - Show an empty state that teaches something: "No orders yet today. Orders appear here as tables order."

Acceptance:
- Switching to Month never shows Today's bars.
- The chart reads left to right in time with no scrollbar at 1280 or 375.
- The phone dashboard is under 2 screens tall above the chart.

### Phase 5: Tables, Staff, Transactions, Settings, Profile. Effort M (split into small PRs).

**Tables**
- Each card shows status (Free / Occupied / Bill asked), seat count and current amount.
- Actions become labelled buttons: "QR card", "Edit", and Delete moved into a ⋮ menu in red with its
  confirm.
- The QR dialog Close goes to 44px.
- Link the label in `floating-label-input.tsx` with `htmlFor`.
- Replace QR's confirm is red (handled by Phase 1).

**Staff**
- Under `sm`, a card list instead of the table; this removes the sideways page scroll.
- Make the table wrapper `relative` so the `sr-only` text stays clipped.
- The "2 accounts" pill becomes plain muted text.
- Edit/Remove become 44px.
- Label the Add Staff inputs.

**Transactions**
- Under `sm`, a card list (time, table, amount, method, with "View bill").
- The counter becomes plain text: "12 transactions".
- Fix pluralisation: "1 person".
- Label the date control and use the shadcn date picker (O9).

**Settings**
- In the nav.
- A full-width two-column layout on desktop: section title and explanation on the left, controls on the
  right.
- One save model per section, with a sticky "Unsaved changes – Save / Discard" bar.
- The bar setting becomes the shadcn `Switch`.
- Payment-QR Remove gets a confirm.
- The subtitle describes all five sections.

**Profile**
- Render one responsive form instead of two copies (`profile-client.tsx`).
- `bg-screen` instead of `bg-gray-50`.
- An h1 via `PageHeader`.
- A skeleton instead of a spinner.
- Opening time becomes a time picker (hour + minute selects, or a typed input with a 30-minute step)
  instead of 48 options.
- Label all 7 fields and name the locate button.

**Guide**
- Align its colour legend with the status colours actually used. Reserve one "needs you" colour that
  isn't the brand copper, e.g. amber-500 with dark text, so action states and routine buttons look
  different. Check 4.5:1 for every status chip.

Acceptance:
- No horizontal page scroll on any route at 375px.
- 0 fields without a programmatic label.
- Every destructive action has a confirm and a red button.

### Phase 6: States and polish. Effort S–M.

1. **Empty states.** Every list (orders, tables, menu, staff, transactions, dashboard lists) says what it is
   and offers the next step: "No tables yet. Add your first table to print its QR card. [Add table]".
2. **Loading.** Skeletons that match the final layout (visible now that `bg-muted` exists) replace
   spinners on Orders and Profile.
3. **Motion.**
   - 150–200ms ease-out on hover and press.
   - Dialogs and sheets enter in 200ms and exit in 150ms.
   - Honour `prefers-reduced-motion` everywhere.
4. **Copy pass.**
   - Nouns in headings, verb + object on buttons ("Add table", "Save tax settings", "Print QR card").
   - One date format ("24 Nov 2026, 7:40 PM").
   - "Nu." always followed by a space.
5. **Check.**
   - Re-run `impeccable detect` and the overlay on all routes.
   - axe or Lighthouse accessibility on each route.
   - Target: 0 contrast failures, 0 unnamed controls, 0 targets under 44px on phone (except inline text
     links), and no horizontal scroll at 375px.

---

## 7. Suggested order and size

| Order | PR | Phase | Effort | Depends on |
|---|---|---|---|---|
| 1 | Tokens, font, disabled, focus, one button, one dialog | 1 | M | – |
| 2 | Page header and shell, names, sidebar groups, breadcrumb | 2 | M | 1 |
| 3 | Add Order picker, cart guard, Paid reason, order targets | 3 | L | 1 |
| 4 | Menu setup: no alerts, a11y names, item search, sold-out list | 3 | M | 1 |
| 5 | Dashboard: period state, chart, KPIs, segmented control | 4 | M | 1 |
| 6 | Staff and Transactions phone card lists | 5 | S | 1, 2 |
| 7 | Tables cards, Settings layout and save bar, Profile single form | 5 | M | 1, 2 |
| 8 | Empty/loading states, motion, copy pass, final check | 6 | S–M | all |

Total about 3–4 weeks for one developer, or about 2 weeks for two working in parallel after PR 1.

---

## 8. Open decisions for the team

1. **Home during service.** Should owners land on Orders while the restaurant is open, with Dashboard
   becoming the end-of-day report?
2. **The "needs you" colour.** Brand copper is on every routine button. Pick a separate attention colour
   for states (suggested: amber with dark text), or make routine buttons neutral and keep copper for the
   single primary action per screen?
3. **Headline numbers.** Are GST and service charge headline KPIs for owners, or secondary?
4. **Phase 1 visual diff.** Fixing the tokens makes grey secondary text, red destructive buttons and new
   focus rings appear everywhere at once. Ship it as one PR, or behind a page-by-page migration?
