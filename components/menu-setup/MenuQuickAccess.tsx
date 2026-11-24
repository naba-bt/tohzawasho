"use client";

import { Eye, EyeOff, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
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

// One tap: mark a dish sold out, or bring it back. The name says which dish, because the same
// button is repeated down a list.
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
      variant={item.is_available ? "outline" : "default"}
      size="sm"
      onClick={onToggle}
      disabled={busy}
      aria-label={item.is_available ? `Mark ${item.name} sold out` : `Restore ${item.name}`}
      className={cn("h-11 shrink-0 gap-1.5 md:h-9", className)}
    >
      {busy ? (
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      ) : item.is_available ? (
        <EyeOff className="h-4 w-4" aria-hidden="true" />
      ) : (
        <Eye className="h-4 w-4" aria-hidden="true" />
      )}
      {item.is_available ? "Sold out" : "Restore"}
    </Button>
  );
}

// Dishes sold out right now, at the top of the page, each one tap from coming back.
export function SoldOutToday({
  categories,
  togglingId,
  onToggle,
}: {
  categories: MenuCategoryData[];
  togglingId: string | null;
  onToggle: (categoryId: string, item: DatabaseMenuItem) => void;
}) {
  const soldOut = categories.flatMap((c) =>
    c.items.filter((i) => !i.is_available).map((item) => ({ item, category: c })),
  );
  if (soldOut.length === 0) return null;

  return (
    <section aria-labelledby="sold-out-today" className="rounded-lg border border-primary/40 bg-primary/5 p-4">
      <h2 id="sold-out-today" className="text-base font-semibold">
        Sold out today ({soldOut.length})
      </h2>
      <p className="text-sm text-muted-foreground">Customers cannot order these. Tap Restore when they are back.</p>
      <ul className="mt-3 divide-y">
        {soldOut.map(({ item, category }) => (
          <li key={item.id} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{item.name}</p>
              <p className="truncate text-sm text-muted-foreground">{category.name}</p>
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
