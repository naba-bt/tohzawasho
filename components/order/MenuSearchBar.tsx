"use client";

import { useEffect, useRef, useState } from "react";
import { Search, Loader2, Leaf } from "lucide-react";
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

  // Debounced search
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (!query.trim()) {
      setResults([]);
      setIsOpen(false);
      return;
    }

    debounceRef.current = setTimeout(async () => {
      setIsLoading(true);
      const res = await searchMenuItems(query);
      if (res.success && res.results) {
        setResults(res.results);
        setIsOpen(true);
      }
      setIsLoading(false);
    }, 300);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query]);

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

  return (
    <div ref={containerRef} className="relative w-full">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          placeholder="Search menu..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="pl-9 pr-9"
          autoComplete="off"
        />
        {isLoading && (
          <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
        )}
      </div>

      {/* Dropdown */}
      {isOpen && (
        <div className="absolute top-full left-0 right-0 z-50 mt-1 max-h-72 overflow-y-auto rounded-lg border bg-background shadow-lg">
          {results.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">
              No items found for &ldquo;{query}&rdquo;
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
                  e.preventDefault(); // prevent input blur before select
                  handleSelect(item);
                }}
              >
                {/* Veg/Non-veg indicator */}
                {item.is_vegetarian !== null && (
                  <span
                    className={cn(
                      "mt-0.5 shrink-0",
                      item.is_vegetarian ? "text-green-600" : "text-red-500",
                    )}
                  >
                    <Leaf className="h-3.5 w-3.5" />
                  </span>
                )}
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
