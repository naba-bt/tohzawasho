"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { getCompleteMenu } from "@/lib/actions/menu/actions";
import { searchMenuItems } from "@/lib/actions/order/actions";
import { MenuSearchResult } from "@/lib/types/order";
import { cn } from "@/lib/utils";
import { formatPriceRange } from "@/lib/utils/menu-price";

interface PickerItem extends MenuSearchResult {
  /** false when the dish is marked sold out */
  available: boolean;
  category_id: string;
}

interface PickerCategory {
  id: string;
  name: string;
}

interface MenuPickerProps {
  /** Called on every tap on a tile (the panel opens the size picker when the dish has several sizes). */
  onPick: (item: MenuSearchResult) => void;
  /** How many of each dish are in the order now, by menu item id, shown on the tile. */
  quantities: Record<string, number>;
  /** Owners can open the Menu page from the empty state; staff cannot. */
  canEditMenu?: boolean;
  /** Called when neither menu source loads, so the panel can fall back to the typed search. */
  onLoadFailed?: () => void;
}

type LoadState =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      categories: PickerCategory[];
      items: PickerItem[];
      /** true when only the first search page is known (staff accounts), so typing asks the server */
      partial: boolean;
    };

function toPickerItems(results: MenuSearchResult[]): {
  categories: PickerCategory[];
  items: PickerItem[];
} {
  const categories: PickerCategory[] = [];
  const items = results.map((r) => {
    let cat = categories.find((c) => c.name === r.category_name);
    if (!cat) {
      cat = { id: r.category_name, name: r.category_name };
      categories.push(cat);
    }
    return { ...r, available: true, category_id: cat.id };
  });
  return { categories, items };
}

async function loadMenu(): Promise<LoadState> {
  // Owners get the whole menu, including sold-out dishes (shown, but not tappable).
  try {
    const full = await getCompleteMenu();
    if (full.success && full.categories) {
      const categories: PickerCategory[] = [];
      const items: PickerItem[] = [];
      for (const cat of full.categories) {
        categories.push({ id: cat.id, name: cat.name });
        for (const item of cat.items) {
          if (item.is_hidden) continue; // a hidden dish is not on the menu being ordered from
          items.push({
            id: item.id,
            name: item.name,
            description: item.description ?? undefined,
            image_url: item.image_url ?? undefined,
            is_vegetarian: item.is_vegetarian,
            has_multiple_sizes: item.has_multiple_sizes,
            category_name: cat.name,
            category_id: cat.id,
            available: item.is_available,
            sizes: item.sizes.map((s) => ({
              id: s.id,
              size_name: s.size_name,
              price: Number(s.price),
            })),
          });
        }
      }
      return {
        status: "ready",
        categories: categories.filter((c) => items.some((i) => i.category_id === c.id)),
        items,
        partial: false,
      };
    }
  } catch {
    // fall through to the staff search below
  }

  // Waiters cannot read the owner's menu list, so they get the same first page the search box shows.
  try {
    const res = await searchMenuItems("");
    if (res.success && res.results) {
      return { status: "ready", ...toPickerItems(res.results), partial: true };
    }
  } catch {
    // handled below
  }
  return { status: "error" };
}

function DietDot({ isVegetarian }: { isVegetarian: boolean | null }) {
  if (isVegetarian === null) return null;
  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "mt-1 h-2.5 w-2.5 shrink-0 rounded-full",
          isVegetarian ? "bg-green-600" : "bg-red-600",
        )}
      />
      <span className="sr-only">{isVegetarian ? "Vegetarian" : "Non-vegetarian"}</span>
    </>
  );
}

function DishTile({
  item,
  quantity,
  onPick,
}: {
  item: PickerItem;
  quantity: number;
  onPick: (item: MenuSearchResult) => void;
}) {
  const hasPrice = item.sizes.length > 0;
  const disabled = !item.available || !hasPrice;
  const prices = item.sizes.map((s) => s.price);

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onPick(item)}
      className={cn(
        "group relative flex min-h-[72px] w-full flex-col justify-between gap-1 rounded-lg border bg-background p-3 text-left transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        disabled
          ? "cursor-not-allowed bg-muted text-muted-foreground"
          : "hover:border-primary hover:bg-primary/5 active:translate-y-px",
        quantity > 0 && !disabled && "border-primary-strong",
      )}
    >
      <span className="flex items-start gap-2">
        <DietDot isVegetarian={item.is_vegetarian} />
        <span className={cn("line-clamp-2 text-sm font-medium leading-snug", !disabled && "pr-6")}>
          {item.name}
        </span>
      </span>
      <span className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
        {!item.available ? (
          <span className="font-medium">Sold out</span>
        ) : !hasPrice ? (
          <span>No price set</span>
        ) : (
          <>
            <span className="whitespace-nowrap font-semibold tabular-nums text-primary-ink">{formatPriceRange(prices)}</span>
            {item.has_multiple_sizes && item.sizes.length > 1 && (
              <span className="whitespace-nowrap text-xs text-muted-foreground">{item.sizes.length} sizes</span>
            )}
          </>
        )}
      </span>
      {/* Before it is in the order a faint + says the tile adds it; after, the count in the order. */}
      {quantity === 0 && !disabled && (
        <span
          aria-hidden="true"
          className="absolute right-2 top-2 flex size-6 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors group-hover:border-primary group-hover:bg-primary group-hover:text-white"
        >
          <Plus className="size-3.5" />
        </span>
      )}
      {quantity > 0 && (
        <span
          aria-label={`${quantity} in order`}
          className="absolute right-2 top-2 flex h-6 min-w-6 items-center justify-center rounded-full bg-primary-strong px-1.5 text-xs font-semibold text-white"
        >
          {quantity}
        </span>
      )}
    </button>
  );
}

export default function MenuPicker({ onPick, quantities, canEditMenu = false, onLoadFailed }: MenuPickerProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [serverResults, setServerResults] = useState<{ query: string; items: PickerItem[] } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const failedRef = useRef(onLoadFailed);
  useEffect(() => {
    failedRef.current = onLoadFailed;
  });

  const load = useCallback(() => {
    loadMenu().then((next) => {
      setState(next);
      if (next.status === "error") failedRef.current?.();
    });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const partial = state.status === "ready" && state.partial;
  const trimmed = query.trim();

  // Staff accounts only know the first page of dishes, so a typed search asks the server.
  useEffect(() => {
    if (!partial || !trimmed) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      const res = await searchMenuItems(trimmed);
      if (res.success && res.results) {
        setServerResults({ query: trimmed, items: toPickerItems(res.results).items });
      }
    }, 250);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [partial, trimmed]);

  const visible = useMemo(() => {
    if (state.status !== "ready") return [];
    if (trimmed) {
      if (partial) return serverResults?.query === trimmed ? serverResults.items : [];
      const q = trimmed.toLowerCase();
      return state.items.filter(
        (i) => i.name.toLowerCase().includes(q) || i.category_name.toLowerCase().includes(q),
      );
    }
    return categoryId ? state.items.filter((i) => i.category_id === categoryId) : state.items;
  }, [state, trimmed, partial, serverResults, categoryId]);

  const grouped = useMemo(() => {
    if (state.status !== "ready" || trimmed || categoryId) return null;
    return state.categories
      .map((c) => ({ category: c, items: visible.filter((i) => i.category_id === c.id) }))
      .filter((g) => g.items.length > 0);
  }, [state, trimmed, categoryId, visible]);

  const handlePick = (item: MenuSearchResult) => {
    setAnnouncement(`${item.name} added to the order`);
    onPick(item);
  };

  const renderGrid = (items: PickerItem[]) => (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]">
      {items.map((item) => (
        <DishTile key={item.id} item={item} quantity={quantities[item.id] ?? 0} onPick={handlePick} />
      ))}
    </div>
  );

  return (
    <section aria-label="Menu" className="overflow-hidden rounded-xl border bg-card">
      {/* As tall as the screen, ending level with the order column beside it (whatever the category shows): the search and the categories stay at the top while the dishes scroll under them. */}
      <div className="max-h-[60dvh] overflow-y-auto lg:h-[calc(100dvh-7rem-2px)] lg:max-h-none">
        <div className="sticky top-0 z-10 space-y-2.5 border-b bg-card p-3">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              aria-label="Search dishes"
              placeholder="Search dishes"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-11 pl-9 pr-10 text-base md:h-9 md:text-sm coarse:h-11"
              autoComplete="off"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery("")}
                className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {state.status === "ready" && state.items.some((i) => i.is_vegetarian !== null) && (
            <p className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden="true">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-green-600" />
                Vegetarian
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-red-600" />
                Non-vegetarian
              </span>
            </p>
          )}

          {state.status === "ready" && !trimmed && state.categories.length > 1 && (
            <div
              role="group"
              aria-label="Categories"
              className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1 [mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {[{ id: null as string | null, name: "All" }, ...state.categories].map((c) => (
                <button
                  key={c.id ?? "all"}
                  type="button"
                  aria-pressed={categoryId === c.id}
                  onClick={() => setCategoryId(c.id)}
                  className={cn(
                    "min-h-11 shrink-0 rounded-full border px-4 text-sm font-medium transition-colors md:min-h-8 md:px-3 coarse:min-h-11",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                    categoryId === c.id
                      ? "border-primary-strong bg-primary-strong text-white"
                      : "bg-background hover:bg-muted",
                  )}
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="p-3">
          {state.status === "loading" && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]" aria-busy="true">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-[72px] rounded-lg" />
              ))}
            </div>
          )}

          {state.status === "error" && (
            <div className="py-6 text-center text-sm text-muted-foreground">
              <p>The menu did not load.</p>
              <button
                type="button"
                onClick={() => {
                  setState({ status: "loading" });
                  load();
                }}
                className="mt-2 min-h-11 rounded-md px-4 font-medium text-primary-ink underline underline-offset-2"
              >
                Try again
              </button>
            </div>
          )}

          {state.status === "ready" && state.items.length === 0 && (
            <div className="py-6 text-center text-sm text-muted-foreground">
              <p>No dishes on the menu yet.</p>
              {canEditMenu && (
                <Link
                  href="/owner-dashboard/menu-setup"
                  className="mt-2 inline-flex min-h-11 items-center font-medium text-primary-ink underline underline-offset-2"
                >
                  Add dishes
                </Link>
              )}
            </div>
          )}

          {state.status === "ready" && state.items.length > 0 && visible.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {trimmed ? `No dishes match “${trimmed}”.` : "No dishes in this category yet."}
            </p>
          )}

          {grouped
            ? grouped.map((g) => (
                <div key={g.category.id} className="mb-5 last:mb-0">
                  <h3 className="mb-2 text-sm font-semibold text-foreground">
                    {g.category.name}
                  </h3>
                  {renderGrid(g.items)}
                </div>
              ))
            : visible.length > 0 && renderGrid(visible)}
        </div>
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </section>
  );
}
