// app/t/[token]/client.tsx
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MapPin, Search, UtensilsCrossed, X } from "lucide-react";
import MenuItemRow from "@/components/customer-menu/MenuItemRow";
import MenuItemSheet from "@/components/customer-menu/MenuItemSheet";
import VegMark from "@/components/customer-menu/VegMark";
import {
  useSoldOutIds,
  withLiveAvailability,
} from "@/components/customer-menu/useSoldOut";
import { MenuItem } from "@/lib/types/menu";
import { PublicMenuData } from "@/lib/types/table-management";
import { transformDatabaseToCustomerMenu } from "@/lib/utils/menu-transform";
import { cn } from "@/lib/utils";

interface CustomerMenuClientProps {
  menuData: PublicMenuData;
  /** The table's public token. When given, the menu checks for sold-out dishes while it is open. */
  token?: string;
}

type VegFilter = "all" | "veg" | "non-veg";

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2 focus-visible:ring-offset-screen";

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export default function CustomerMenuClient({
  menuData,
  token,
}: CustomerMenuClientProps) {
  const transformed = useMemo(
    () => transformDatabaseToCustomerMenu(menuData),
    [menuData],
  );
  const { restaurant } = transformed;

  // The live sold-out answer wins over the cached page; sold-out dishes sort last.
  const soldOutIds = useSoldOutIds(token);
  const menuItems = useMemo(
    () => withLiveAvailability(transformed.menuItems, soldOutIds),
    [transformed.menuItems, soldOutIds],
  );
  const sections = useMemo(
    () =>
      transformed.sections.map((s) => ({
        ...s,
        items: withLiveAvailability(s.items, soldOutIds),
      })),
    [transformed.sections, soldOutIds],
  );

  const [searchTerm, setSearchTerm] = useState("");
  const [vegFilter, setVegFilter] = useState<VegFilter>("all");
  const [selectedItem, setSelectedItem] = useState<MenuItem | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const openItem = (item: MenuItem) => {
    openerRef.current = document.activeElement as HTMLElement | null;
    setSelectedItem(item);
  };
  const [activeSection, setActiveSection] = useState(sections[0]?.id ?? "");
  const [stickyHeight, setStickyHeight] = useState(0);

  const stickyRef = useRef<HTMLDivElement>(null);
  const chipRowRef = useRef<HTMLDivElement>(null);
  // While a chip tap is scrolling the page, ignore the scroll-spy so the
  // highlight doesn't flicker through the sections in between.
  const jumpingRef = useRef(false);

  const query = searchTerm.trim().toLowerCase();
  const isSearching = query.length > 0;

  // Veg filter chips only help when the menu has both kinds.
  const showVegFilter =
    menuItems.some((i) => i.isVeg === true) &&
    menuItems.some((i) => i.isVeg === false);

  const matchesVeg = useCallback(
    (item: MenuItem) =>
      vegFilter === "all" ||
      (vegFilter === "veg" && item.isVeg === true) ||
      (vegFilter === "non-veg" && item.isVeg === false),
    [vegFilter],
  );

  const visibleSections = useMemo(
    () =>
      sections
        .map((s) => ({ ...s, items: s.items.filter(matchesVeg) }))
        .filter((s) => s.items.length > 0),
    [sections, matchesVeg],
  );

  const searchResults = useMemo(
    () =>
      isSearching
        ? menuItems.filter(
            (item) =>
              item.name.toLowerCase().includes(query) ||
              item.description.toLowerCase().includes(query),
          )
        : [],
    [isSearching, menuItems, query],
  );

  // Keep scroll offsets in step with the sticky bar's real height.
  useEffect(() => {
    const el = stickyRef.current;
    if (!el) return;
    const update = () => setStickyHeight(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Scroll-spy: the active section is the last one whose heading has reached the
  // sticky bar. At the very bottom of the page, the last section wins.
  useEffect(() => {
    if (isSearching) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (jumpingRef.current) return;
      const els = [...document.querySelectorAll<HTMLElement>("[data-section]")];
      if (!els.length) return;
      const line = stickyHeight + 24;
      const atBottom =
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      let current = els[0];
      for (const el of els) {
        if (el.getBoundingClientRect().top <= line) current = el;
      }
      if (atBottom) current = els[els.length - 1];
      setActiveSection(current.dataset.section ?? "");
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [isSearching, stickyHeight, visibleSections]);

  // Keep the active chip visible inside the horizontally scrolling chip row.
  useEffect(() => {
    const row = chipRowRef.current;
    const chip = row?.querySelector<HTMLElement>(`[data-chip="${activeSection}"]`);
    if (!row || !chip) return;
    const pad = 48;
    const left = chip.offsetLeft;
    const right = left + chip.offsetWidth;
    const viewLeft = row.scrollLeft;
    const viewRight = viewLeft + row.clientWidth;
    // Only move the row when the chip is (nearly) out of view.
    if (left >= viewLeft + pad && right <= viewRight - pad) return;
    if (left < viewLeft + pad && viewLeft === 0) return;
    const target = left - row.clientWidth / 2 + chip.offsetWidth / 2;
    // During a chip-tap jump the page is already smooth-scrolling; a second smooth
    // scroll on the chip row would cancel it in Chromium, so move the row instantly.
    row.scrollTo({
      left: Math.max(0, target),
      behavior: prefersReducedMotion() || jumpingRef.current ? "auto" : "smooth",
    });
  }, [activeSection]);

  const jumpTo = (id: string) => {
    const el = document.getElementById(`section-${id}`);
    if (!el) return;
    setActiveSection(id);
    jumpingRef.current = true;
    // Page scroll is computed, not scrollIntoView: a smooth scrollIntoView gets
    // cancelled when the chip row starts its own smooth scroll in the same frame.
    const top = el.getBoundingClientRect().top + window.scrollY - stickyHeight - 8;
    window.scrollTo({
      top: Math.max(0, top),
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
    window.setTimeout(() => (jumpingRef.current = false), 800);
  };

  const toggleVeg = (value: Exclude<VegFilter, "all">) =>
    setVegFilter((current) => (current === value ? "all" : value));

  const location = menuData.restaurant.location?.trim();
  const tableNumber = menuData.table.table_number;
  let rowIndex = 0;

  return (
    <div
      className="font-poppins min-h-screen bg-screen text-text selection:bg-copper-100 selection:text-copper-900"
      style={{ ["--sticky-h" as string]: `${stickyHeight}px` }}
    >
      <div className="mx-auto max-w-2xl">
        {/* Header (scrolls away; the search and categories stay) */}
        <header className="px-4 pb-4 pt-6">
          <div className="flex items-start gap-3">
            <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-copper-50 ring-1 ring-copper-100">
              {menuData.restaurant.logo_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={menuData.restaurant.logo_url}
                  alt=""
                  className="size-full object-cover"
                />
              ) : (
                <UtensilsCrossed className="size-6 text-copper-700" aria-hidden />
              )}
            </div>

            <div className="min-w-0 flex-1">
              <p className="text-sm text-stone-600">Kuzu! Welcome to</p>
              <h1 className="text-[1.625rem] font-semibold leading-tight tracking-[-0.01em] text-copper-800 text-balance">
                {restaurant.name}
              </h1>
              {location && (
                <p className="mt-1 flex items-center gap-1 text-sm text-stone-600">
                  <MapPin className="size-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{location}</span>
                </p>
              )}
            </div>

            <p className="mt-0.5 shrink-0 rounded-full bg-copper-50 px-3 py-1.5 text-sm font-medium text-copper-800 ring-1 ring-copper-100">
              Table {tableNumber}
            </p>
          </div>
        </header>

        {/* Sticky search + category chips */}
        <div
          ref={stickyRef}
          className="sticky top-0 z-30 border-b border-stone-200 bg-screen"
        >
          <div className="px-4 pb-3 pt-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-stone-500"
                aria-hidden
              />
              <input
                type="search"
                inputMode="search"
                enterKeyHint="search"
                placeholder="Search dishes"
                aria-label="Search dishes"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="h-11 w-full appearance-none rounded-xl bg-white pl-10 pr-11 text-[0.9375rem] text-text ring-1 ring-stone-200 placeholder:text-stone-500 focus:outline-none focus:ring-2 focus:ring-copper-700 [&::-webkit-search-cancel-button]:hidden"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm("")}
                  aria-label="Clear search"
                  className={cn(
                    "absolute right-0 top-0 flex size-11 items-center justify-center rounded-xl text-stone-500 hover:text-text",
                    focusRing,
                  )}
                >
                  <X className="size-4" aria-hidden />
                </button>
              )}
            </div>
          </div>

          {!isSearching && (
            <nav aria-label="Menu categories">
              <div
                ref={chipRowRef}
                className="flex items-center gap-2 overflow-x-auto px-4 pb-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {showVegFilter && (
                  <>
                    <FilterChip
                      label="Veg"
                      pressed={vegFilter === "veg"}
                      onClick={() => toggleVeg("veg")}
                      tone="veg"
                    />
                    <FilterChip
                      label="Non-veg"
                      pressed={vegFilter === "non-veg"}
                      onClick={() => toggleVeg("non-veg")}
                      tone="non-veg"
                    />
                    <span aria-hidden className="mx-1 h-6 w-px shrink-0 bg-stone-200" />
                  </>
                )}
                {visibleSections.map((section) => {
                  const active = section.id === activeSection;
                  return (
                    <button
                      key={section.id}
                      type="button"
                      data-chip={section.id}
                      aria-current={active ? "true" : undefined}
                      onClick={() => jumpTo(section.id)}
                      className={cn(
                        "h-10 shrink-0 whitespace-nowrap rounded-full px-4 text-sm font-medium transition-colors",
                        active
                          ? "bg-copper-700 text-white"
                          : "bg-white text-stone-700 ring-1 ring-stone-200 hover:ring-copper-200",
                        focusRing,
                      )}
                    >
                      {section.name}
                    </button>
                  );
                })}
              </div>
            </nav>
          )}
        </div>

        <main className="px-4 pb-6">
          {isSearching ? (
            <section aria-live="polite" className="pt-4">
              <h2 className="text-sm text-stone-600">
                {searchResults.length === 0
                  ? "No dishes match"
                  : `${searchResults.length} ${searchResults.length === 1 ? "dish" : "dishes"} for`}{" "}
                <span className="font-semibold text-text">“{searchTerm.trim()}”</span>
              </h2>
              {searchResults.length === 0 ? (
                <EmptyState
                  title="Nothing by that name"
                  body="Try a shorter word, or browse the categories."
                  action="Clear search"
                  onAction={() => setSearchTerm("")}
                />
              ) : (
                <ul className="mt-1 divide-y divide-stone-200">
                  {searchResults.map((item) => (
                    <li key={item.id}>
                      <MenuItemRow item={item} onSelect={openItem} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : visibleSections.length === 0 ? (
            <EmptyState
              title={
                vegFilter === "veg"
                  ? "No vegetarian dishes right now"
                  : vegFilter === "non-veg"
                    ? "No non-vegetarian dishes right now"
                    : "The menu is being updated"
              }
              body={
                vegFilter === "all"
                  ? "Please ask your server what's available today."
                  : "Clear the filter to see the whole menu."
              }
              action={vegFilter === "all" ? undefined : "Show all dishes"}
              onAction={() => setVegFilter("all")}
            />
          ) : (
            visibleSections.map((section) => (
              <section
                key={section.id}
                id={`section-${section.id}`}
                data-section={section.id}
                aria-labelledby={`heading-${section.id}`}
                className="scroll-mt-[calc(var(--sticky-h)+0.5rem)] pt-7"
              >
                <h2
                  id={`heading-${section.id}`}
                  className="flex items-baseline gap-2 text-lg font-semibold tracking-[-0.01em]"
                >
                  {section.name}
                  <span className="text-sm font-normal text-stone-500">
                    {section.items.length}
                  </span>
                </h2>
                <ul className="mt-1 divide-y divide-stone-200">
                  {section.items.map((item) => (
                    <li key={item.id}>
                      <MenuItemRow
                        item={item}
                        onSelect={openItem}
                        prioritizeImage={rowIndex++ < 4}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </main>

        <footer className="mt-4 border-t border-stone-200 px-4 py-8 text-center">
          <p className="font-medium text-copper-800">Thank you for dining with us!</p>
          <p className="mt-1 text-sm text-stone-600">Do visit us again</p>
          <p className="mt-6 text-xs text-stone-500">
            Toh Zawa Sho · Powered by NabaTech
          </p>
        </footer>
      </div>

      <MenuItemSheet
        item={selectedItem}
        onClose={() => setSelectedItem(null)}
        returnFocusRef={openerRef}
      />
    </div>
  );
}

function FilterChip({
  label,
  pressed,
  onClick,
  tone,
}: {
  label: string;
  pressed: boolean;
  onClick: () => void;
  tone: "veg" | "non-veg";
}) {
  const veg = tone === "veg";
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-3.5 text-sm font-medium transition-colors",
        pressed
          ? veg
            ? "bg-green-50 text-green-800 ring-2 ring-green-700"
            : "bg-red-50 text-red-800 ring-2 ring-red-700"
          : "bg-white text-stone-700 ring-1 ring-stone-200 hover:ring-stone-300",
        focusRing,
      )}
    >
      <VegMark isVeg={veg} decorative />
      {label}
    </button>
  );
}

function EmptyState({
  title,
  body,
  action,
  onAction,
}: {
  title: string;
  body: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <div className="py-16 text-center">
      <p className="text-base font-semibold text-text">{title}</p>
      <p className="mx-auto mt-1 max-w-xs text-sm text-stone-600">{body}</p>
      {action && onAction && (
        <button
          type="button"
          onClick={onAction}
          className={cn(
            "mt-5 h-11 rounded-full bg-copper-700 px-5 text-sm font-medium text-white hover:bg-copper-800",
            focusRing,
          )}
        >
          {action}
        </button>
      )}
    </div>
  );
}
