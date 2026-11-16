# UI/UX audit: customer menu and owner dashboard

Branch `ui/new-design`, 2026-11-13. Checked in the running app with the dev seed (Druk Cafe), at phone
size (375px) and desktop (1280px). Not covered: waiter and kitchen views, landing pages, sign-up/login,
super-admin.

Rule for every fix: **keep the current theme**: copper `#C78853`, off-white page `#FBFEF9`, near-black
text `#040403`, white cards, Poppins.

---

## 0. Foundations (fix first; most screen fixes depend on these)

| # | Problem | Evidence | Fix |
|---|---|---|---|
| F1 | **Two coppers.** Tailwind `primary` is `#C78853`, but `#CD8B65` is hard-coded 57 times, plus `orange-600` on the dish dialog price. | `git grep '#CD8B65'`; dish dialog price renders orange, card price renders copper | One copper scale in `tailwind.config.ts` (below) and replace every hard-coded hex with tokens. |
| F2 | **Copper fails contrast as text and as button background.** Copper on white is 2.97:1; white button text on copper is 2.85:1. WCAG AA needs 4.5:1 for normal text. Affects prices, "Druk Cafe" title, links, every primary button. | measured | Keep `#C78853` as the brand fill (surfaces, icons, active nav, chart bars). Add a darker shade of the **same hue** for text and button fills: `#A26635` (4.68:1) and `#8B582D` (5.95:1) for hover/pressed. Visually still the same copper family. |
| F3 | **Poppins is loaded but never shown.** `globals.css` sets `body { font-family: Arial }`, which overrides the Poppins variable on `<body>`. Every screen renders in Arial. | computed style: `Arial, Helvetica` | Remove the Arial rule; set `font-sans` to `var(--font-poppins)`. Biggest single visual upgrade for the least work. |
| F4 | **shadcn tokens are still the stock black/zinc theme.** `--primary` is near-black, `--ring` black, so shadcn buttons, focus rings and selects ignore the brand. Grays mix `gray-*` (Tailwind) and `zinc` (shadcn). | `app/globals.css` | Map shadcn `--primary`, `--ring`, `--accent` to the copper scale; use one gray family. |
| F5 | Disabled buttons are pale copper (`Paid`, `Place Order`, `Save Settings`) and look like a washed-out brand colour rather than "not yet". | screenshots | Neutral disabled style (gray-100 bg, gray-400 text) plus a visible reason next to it. |

Proposed copper scale (same hue as `#C78853`):

```
copper-50  #FBF5EF   tinted backgrounds, selected rows
copper-100 #F3E4D6   chips, badges
copper-500 #C78853   brand fill, icons, active nav, chart bars (current primary)
copper-600 #AD6E38   hover on fills
copper-700 #A26635   text, links, prices, primary button bg (AA 4.68:1)
copper-800 #8B582D   pressed state, headings on tint (AA 5.95:1)
```

---

## 1. Customer menu (`/t/<token>`, phone)

| # | Sev. | Problem | Fix |
|---|---|---|---|
| C1 | High | **Menu is not organised by category.** All dishes sit in one flat grid; categories hide behind an "All Categories" dropdown. On a real 40–80 item menu, diners scroll blindly. | Sticky, horizontally scrollable category chips under the header; the grid split into sections with headings ("Mains", "Drinks"); tapping a chip scrolls to its section and the active chip follows the scroll. |
| C2 | High | **Prices fail contrast** (copper 14px on white, 2.97:1) and dish dialog uses a different orange. | `copper-700` for prices, same token everywhere. |
| C3 | Med | **Descriptions are 12px gray.** Too small to read in dim restaurant light. | 14px, `line-clamp-2` on cards, full text in dialog. |
| C4 | Med | **Dish dialog:** Escape doesn't close it, no `role="dialog"`/focus trap, page behind still scrolls. On phones a centred popup feels like a desktop modal. | Use the existing shadcn `Dialog` (or a bottom sheet on phones): Escape, focus trap, scroll lock come built in. |
| C5 | Med | **Veg / Non-veg filters:** the dots are grey until selected, so the colour meaning is lost; filters, category dropdown and search take three separate rows of the first screen. | Green/red dots always on; combine filters into the category chip row; search collapses to an icon when scrolling. |
| C6 | Low | No table number or restaurant info on the page (title has "Table T1", screen doesn't). Diners can't confirm they scanned the right table. | Small "Table T1" pill in the header; hours/location in a tappable info row. |
| C7 | Low | Placeholder bowl image shows for every dish without a photo, so a menu without photos looks repetitive. | Text-only card layout (compact list row) when an item has no photo, instead of the same illustration repeated. |
| C8 | Low | Heading structure: two `<h1>`s ("Kuzu! Welcome to" and dish name), restaurant name is a `<p>`. | Restaurant name as the single `h1`; dish names `h3`. |

## 2. Owner dashboard

| # | Sev. | Problem | Fix |
|---|---|---|---|
| O1 | High | **Revenue chart runs backwards**: hours go 9 PM → 12 AM left to right, and it needs a horizontal scrollbar. | Chronological left-to-right, only open hours (or 6 AM–11 PM), fits the card without scrolling. |
| O2 | High | **Add Order hides the menu in a search dropdown.** Staff must click/type to see items; with a large menu that's slow during a rush. | Category tabs + tappable item grid (big targets), search on top, running order summary on the side (bottom sheet on phone). |
| O3 | Med | **Revenue card uses a `$` icon** for Ngultrum. | Neutral icon (banknote/wallet) or "Nu." glyph. |
| O4 | Med | **Phone: date range tabs wrap 3 + 2** ("Year", "Custom" on a second ragged row); KPI cards are one per row, so the four numbers take 3 screens. | Single scrollable segmented control; KPIs in a 2 × 2 grid on phones. |
| O5 | Med | **Tables page:** QR / Edit / Delete are tiny icons with ~8px labels; "How to use QR codes" is unstyled text floating on the page; table cards show no status. | Larger action buttons (Delete visually separated, red, confirms), status and seats on each card, instructions in a dismissible tip card. |
| O6 | Med | **"Paid" disabled reason** is tiny gray text below the button ("2 items not yet served"). | Reason inline on the button area with an icon, or an enabled button that explains on tap. |
| O7 | Low | Naming: nav says **Staff**, page says **Employee Management**, URL `/employee`. Orders nav vs "Order Management". | One name per page (Staff, Orders). |
| O8 | Low | **Settings and Profile are not in the sidebar** (only via the account menu at the bottom). Settings form is half-width with lots of empty space. | Add Settings to the nav; full-width form sections. |
| O9 | Low | Transactions: "1 transaction" counter is styled like a button; native date input looks different per browser. | Plain text count; shadcn date picker. |
| O10 | Low | Sidebar toggle is a 28×28 tap target on phones. | 44×44 minimum. |

---

## Suggested order of work

1. **Foundations F1–F5** (one PR-sized change): copper scale, Poppins, shadcn tokens, disabled style.
   Every screen improves at once and the later work uses the tokens.
2. **Customer menu C1–C5**: category sections + chips, readable cards, proper dialog/bottom sheet.
3. **Owner O1, O2, O4**: chart, Add Order grid, phone dashboard.
4. Remaining medium/low items.
