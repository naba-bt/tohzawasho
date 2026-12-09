"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, FolderPlus, Loader2, PackageCheck, PackageX } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { ResponsiveModal } from "@/components/ui/ResponsiveModal";
import { formatPriceRange } from "@/lib/utils/menu-price";
import { cn } from "@/lib/utils";
import type { DatabaseMenuItem } from "./availability";

export interface MenuCategoryData {
  id: string;
  name: string;
  items: DatabaseMenuItem[];
}

export function itemPrice(item: DatabaseMenuItem): string {
  const prices = (item.sizes ?? []).map((s) => s.price);
  return prices.length > 0 ? formatPriceRange(prices) : "No price set";
}

// One tap: mark a dish sold out, or back in stock. The name says which dish, because the same
// button is repeated down a list. Both are outline buttons: a list of them in copper would shout louder than the page's
// one main action, and bringing a dish back is a quiet, routine tap.
export function AvailabilityButton({
  item,
  busy,
  onToggle,
  className,
}: {
  item: DatabaseMenuItem;
  busy: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={onToggle}
      disabled={busy}
      aria-label={item.is_available ? `Mark ${item.name} sold out` : `Mark ${item.name} back in stock`}
      className={cn("h-11 shrink-0 gap-1.5 md:h-9", className)}
    >
      {busy ? (
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      ) : item.is_available ? (
        <PackageX className="h-4 w-4" aria-hidden="true" />
      ) : (
        <PackageCheck className="h-4 w-4" aria-hidden="true" />
      )}
      {item.is_available ? "Sold out" : "Back in stock"}
    </Button>
  );
}

type SoldOutEntry = { item: DatabaseMenuItem; category: MenuCategoryData };

function soldOutEntries(categories: MenuCategoryData[]): SoldOutEntry[] {
  return categories.flatMap((c) =>
    c.items.filter((i) => !i.is_available && !i.is_hidden).map((item) => ({ item, category: c })),
  );
}

function SoldOutList({
  entries,
  togglingId,
  onToggle,
}: {
  entries: SoldOutEntry[];
  togglingId: string | null;
  onToggle: (categoryId: string, item: DatabaseMenuItem) => void;
}) {
  return (
    <ul className="divide-y">
      {entries.map(({ item, category }) => (
        <li key={item.id} className="flex items-center justify-between gap-3 py-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{item.name}</p>
            <p className="truncate text-sm text-muted-foreground">{category.name}</p>
          </div>
          <AvailabilityButton
            item={item}
            busy={togglingId === item.id}
            onToggle={() => onToggle(category.id, item)}
            className="px-2.5 text-[13px]"
          />
        </li>
      ))}
    </ul>
  );
}

const SOLD_OUT_HELP = "Customers cannot order these. Tap Back in stock when a dish is ready again.";

// Dishes sold out right now, in the page's right column on a wide screen, each one tap from coming back.
// On a phone or tablet the column is not shown: SoldOutNotice takes its place.
export function SoldOutToday({
  categories,
  togglingId,
  onToggle,
}: {
  categories: MenuCategoryData[];
  togglingId: string | null;
  onToggle: (categoryId: string, item: DatabaseMenuItem) => void;
}) {
  const soldOut = soldOutEntries(categories);
  if (soldOut.length === 0) {
    return (
      <section aria-labelledby="sold-out-today" className="rounded-xl border bg-muted/40 p-4">
        <h2 id="sold-out-today" className="text-base font-semibold">
          Sold out
        </h2>
        <p className="text-sm text-muted-foreground">
          Nothing is sold out. A dish you mark sold out shows here, one tap from coming back.
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="sold-out-today" className="rounded-xl border bg-muted/40 p-4">
      <h2 id="sold-out-today" className="text-base font-semibold">
        Sold out ({soldOut.length})
      </h2>
      <p className="text-sm text-muted-foreground">{SOLD_OUT_HELP}</p>
      <div className="mt-3">
        <SoldOutList entries={soldOut} togglingId={togglingId} onToggle={onToggle} />
      </div>
    </section>
  );
}

// The version for screens under 1280px wide: one slim line, like a notification, that opens the list in a sheet. With
// nothing sold out it is not there at all, so it never pushes the menu down.
export function SoldOutNotice({
  categories,
  togglingId,
  onToggle,
}: {
  categories: MenuCategoryData[];
  togglingId: string | null;
  onToggle: (categoryId: string, item: DatabaseMenuItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const soldOut = soldOutEntries(categories);
  // The last dish came back in stock while the sheet was open: close it, so it cannot pop open by itself the
  // next time a dish is marked sold out. (Set during render, before the early return, as React allows.)
  if (soldOut.length === 0 && open) setOpen(false);
  if (soldOut.length === 0) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className={cn(
          "flex min-h-12 w-full items-center gap-3 rounded-xl border border-primary/40 bg-primary/5 px-3 py-2 text-left transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          "min-[1280px]:hidden",
        )}
      >
        <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary-ink">
          <PackageX className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1 text-sm">
          <span className="font-semibold tabular-nums">{soldOut.length}</span>{" "}
          {soldOut.length === 1 ? "dish is" : "dishes are"} sold out
        </span>
        <span className="flex shrink-0 items-center gap-0.5 text-sm font-medium text-primary-ink">
          View
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </span>
      </button>
      <ResponsiveModal
        open={open}
        onOpenChange={setOpen}
        title={`Sold out (${soldOut.length})`}
        description={SOLD_OUT_HELP}
        className="sm:max-w-md"
      >
        <SoldOutList entries={soldOut} togglingId={togglingId} onToggle={onToggle} />
      </ResponsiveModal>
    </>
  );
}

// A row of category names with their dish counts. Pick one to show only that category; pick All to
// see them all again. It scrolls sideways on a phone and wraps on a wide screen.
export function CategoryChips({
  categories,
  counts,
  selectedId,
  onSelect,
}: {
  categories: Array<{ id: string; title: string }>;
  counts: Record<string, number>;
  selectedId: string | null;
  onSelect: (categoryId: string | null) => void;
}) {
  const total = categories.reduce((sum, c) => sum + (counts[c.id] ?? 0), 0);
  // One row that scrolls sideways at every width (sixteen categories wrapped onto three rows and pushed the dishes
  // down). When more chips are off to the right the row fades out at that edge, so it reads as scrollable.
  const row = useRef<HTMLDivElement | null>(null);
  const [moreRight, setMoreRight] = useState(false);
  const check = useCallback(() => {
    const el = row.current;
    setMoreRight(!!el && el.scrollWidth - el.scrollLeft - el.clientWidth > 8);
  }, []);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const watch = new ResizeObserver(check);
    watch.observe(el);
    return () => watch.disconnect();
  }, [check, categories.length]);
  const chip = (active: boolean) =>
    cn(
      "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors md:h-9",
      active ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
    );

  return (
    <div
      ref={row}
      role="group"
      aria-label="Show one category"
      onScroll={check}
      className={cn(
        "-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:hidden",
        moreRight && "[mask-image:linear-gradient(to_right,black_calc(100%-3rem),transparent)]",
      )}
    >
      <button type="button" aria-pressed={selectedId === null} onClick={(e) => { onSelect(null); e.currentTarget.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" }); }} className={chip(selectedId === null)}>
        All <span className="tabular-nums opacity-70">{total}</span>
      </button>
      {categories.map((c) => (
        <button
          key={c.id}
          type="button"
          aria-pressed={selectedId === c.id}
          onClick={(e) => {
            onSelect(selectedId === c.id ? null : c.id);
            e.currentTarget.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
          }}
          className={chip(selectedId === c.id)}
        >
          {c.title} <span className="tabular-nums opacity-70">{counts[c.id] ?? 0}</span>
        </button>
      ))}
    </div>
  );
}

// The same choice as the chips, as a list for the left column of a wide screen.
export function CategoryList({
  categories,
  counts,
  selectedId,
  onSelect,
  onAdd,
  enteringId,
}: {
  categories: Array<{ id: string; title: string }>;
  counts: Record<string, number>;
  selectedId: string | null;
  onSelect: (categoryId: string | null) => void;
  /** Adds a category: the dashed button under the heading. */
  onAdd?: () => void;
  /** A category that was just added: its row slides in. */
  enteringId?: string | null;
}) {
  const total = categories.reduce((sum, c) => sum + (counts[c.id] ?? 0), 0);
  const row = (active: boolean) =>
    cn(
      "flex h-9 w-full items-center justify-between gap-3 rounded-md px-3 text-left text-sm transition-colors",
      active ? "bg-primary/10 font-semibold text-primary-ink" : "hover:bg-muted",
    );

  return (
    <section aria-labelledby="category-list" className="rounded-lg border p-2">
      <div className="flex items-center justify-between gap-2 pb-1 pl-3 pt-1">
        <h2 id="category-list" className="text-base font-semibold">
          Categories
        </h2>
        {onAdd && (
          <button
            type="button"
            onClick={onAdd}
            aria-label="Add category"
            title="Add category"
            className="flex h-8 w-8 items-center justify-center rounded-md text-primary-ink transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <FolderPlus className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
        )}
      </div>
      <ul>
        <li>
          <button type="button" aria-pressed={selectedId === null} onClick={() => onSelect(null)} className={row(selectedId === null)}>
            <span>All dishes</span>
            <span className="tabular-nums text-muted-foreground">{total}</span>
          </button>
        </li>
        {categories.map((c) => (
          <li key={c.id} id={`category-row-${c.id}`} className={enteringId === c.id ? "category-enter category-enter-row" : undefined}>
            <button
              type="button"
              aria-pressed={selectedId === c.id}
              onClick={() => onSelect(selectedId === c.id ? null : c.id)}
              className={row(selectedId === c.id)}
            >
              <span className="truncate">{c.title}</span>
              <span className="tabular-nums text-muted-foreground">{counts[c.id] ?? 0}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Dishes from every category that match the search box, with the sold-out switch inline.
export function ItemSearchResults({
  categories,
  query,
  togglingId,
  onToggle,
}: {
  categories: MenuCategoryData[];
  query: string;
  togglingId: string | null;
  onToggle: (categoryId: string, item: DatabaseMenuItem) => void;
}) {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const matches = categories.flatMap((c) =>
    c.items.filter((i) => i.name.toLowerCase().includes(q)).map((item) => ({ item, category: c })),
  );
  if (matches.length === 0) return null;

  return (
    <section aria-labelledby="dish-results" className="rounded-lg border p-4">
      <h2 id="dish-results" className="text-base font-semibold">
        Dishes ({matches.length})
      </h2>
      <ul className="mt-2 divide-y">
        {matches.map(({ item, category }) => (
          <li key={item.id} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="text-sm font-medium">
                {item.name}
                {item.is_hidden && (
                  <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs font-semibold text-muted-foreground">
                    Hidden
                  </span>
                )}
                {!item.is_available && (
                  <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-xs font-semibold text-red-700">
                    Sold out
                  </span>
                )}
              </p>
              <p className="truncate text-sm text-muted-foreground">
                {category.name} <span aria-hidden="true">&middot;</span> {itemPrice(item)}
              </p>
            </div>
            <AvailabilityButton
              item={item}
              busy={togglingId === item.id}
              onToggle={() => onToggle(category.id, item)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

export type StatusFilterValue = "all" | "live" | "hidden";

// All, Live (what guests can see) and Hidden (kept on the menu, not shown to guests), with how many dishes
// each holds. It sits beside the search box and narrows the whole list: the dishes, the category counts and the
// search results.
export function StatusFilter({
  value,
  onChange,
  counts,
}: {
  value: StatusFilterValue;
  onChange: (value: StatusFilterValue) => void;
  counts: Record<StatusFilterValue, number>;
}) {
  const options: Array<{ value: StatusFilterValue; label: string }> = [
    { value: "all", label: "All" },
    { value: "live", label: "Live" },
    { value: "hidden", label: "Hidden" },
  ];
  return (
    <div
      role="group"
      aria-label="Show dishes"
      className="inline-flex h-11 shrink-0 items-center gap-0.5 rounded-lg border bg-muted/50 p-0.5 md:h-9"
    >
      {options.map((o) => {
        const active = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={cn(
              "flex h-full items-center gap-1.5 rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {o.label}
            <span className="tabular-nums text-xs opacity-70">{counts[o.value]}</span>
          </button>
        );
      })}
    </div>
  );
}
