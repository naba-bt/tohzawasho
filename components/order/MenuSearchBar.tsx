"use client";

import { useEffect, useRef, useState } from "react";
import { Search, Loader2, Utensils, GlassWater } from "lucide-react";
import { Input } from "@/components/ui/input";
import { searchMenuItems } from "@/lib/actions/order/actions";
import { MenuSearchResult } from "@/lib/types/order";
import { cn } from "@/lib/utils";

interface MenuSearchBarProps {
  onSelect: (item: MenuSearchResult) => void;
}

export default function MenuSearchBar({ onSelect }: MenuSearchBarProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MenuSearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const runSearch = (q: string) => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setIsLoading(true);
    setIsOpen(true);
    debounceRef.current = setTimeout(
      async () => {
        const res = await searchMenuItems(q);
        if (res.success && res.results) setResults(res.results);
        setIsLoading(false);
      },
      q.trim() ? 300 : 0,
    );
  };

  // Debounced search on query change
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (!isOpen) return; // don't search if dropdown is closed

    setIsLoading(true);
    debounceRef.current = setTimeout(
      async () => {
        const res = await searchMenuItems(query);
        if (res.success && res.results) setResults(res.results);
        setIsLoading(false);
      },
      query.trim() ? 300 : 0,
    );

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, isOpen]);

  // Close dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleSelect = (item: MenuSearchResult) => {
    onSelect(item);
    setQuery("");
    setResults([]);
    setIsOpen(false);
  };

  const handleFocus = () => {
    if (!isOpen) runSearch(query);
  };

  const DietIcon = ({ isVegetarian }: { isVegetarian: boolean | null }) => {
    if (isVegetarian === null) {
      return (
        <GlassWater className="h-3.5 w-3.5 text-sky-500 shrink-0 mt-0.5" />
      );
    }
    return (
      <Utensils
        className={cn(
          "h-3.5 w-3.5 shrink-0 mt-0.5",
          isVegetarian ? "text-green-600" : "text-red-500",
        )}
      />
    );
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
        <Input
          placeholder="Search menu..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={handleFocus}
          className="pl-9"
          autoComplete="off"
        />
      </div>

      {/* Dropdown */}
      {isOpen && (
        <div className="absolute top-full left-0 right-0 z-50 mt-1 max-h-72 overflow-y-auto rounded-lg border bg-background shadow-lg">
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 px-4 py-4 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Searching...</span>
            </div>
          ) : results.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">
              {query.trim()
                ? `No items found for \u201c${query}\u201d`
                : "No menu items available"}
            </p>
          ) : (
            results.map((item) => (
              <button
                key={item.id}
                className={cn(
                  "w-full flex items-start gap-3 px-4 py-2.5 text-left hover:bg-muted/60 transition-colors",
                  "border-b last:border-0",
                )}
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleSelect(item);
                }}
              >
                <DietIcon isVegetarian={item.is_vegetarian} />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{item.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {item.category_name}
                  </p>
                </div>
                {/* Price — show range if multiple sizes */}
                <div className="text-right shrink-0">
                  {item.sizes.length > 0 && (
                    <p className="text-xs font-semibold text-primary">
                      {item.has_multiple_sizes
                        ? `Nu. ${Math.min(...item.sizes.map((s) => s.price)).toFixed(0)}+`
                        : `Nu. ${item.sizes[0]?.price.toFixed(2)}`}
                    </p>
                  )}
                  {item.has_multiple_sizes && (
                    <p className="text-xs text-muted-foreground">
                      {item.sizes.length} sizes
                    </p>
                  )}
                </div>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
