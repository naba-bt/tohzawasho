// app/t/[token]/client.tsx
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LayoutList,
  LayoutGrid,
  ArrowRight,
  ChevronDown,
  List,
  Search,
  UtensilsCrossed,
  X,
} from "lucide-react";
import CategorySheet from "@/components/customer-menu/CategorySheet";
import DishCard from "@/components/customer-menu/DishCard";
import DishLine from "@/components/customer-menu/DishLine";
import KindIcon from "@/components/customer-menu/KindIcon";
import MenuItemRow from "@/components/customer-menu/MenuItemRow";
import MenuItemSheet from "@/components/customer-menu/MenuItemSheet";
import MenuUnavailable from "@/components/customer-menu/MenuUnavailable";
import { OrderBar, OrderSheet, hasList } from "@/components/customer-menu/OrderBar";
import { CallWaiterButton, CallWaiterDialog, CallWaiterPill, CallWaiterRow } from "@/components/customer-menu/CallWaiter";
import { useWaiterCall } from "@/components/customer-menu/useWaiterCall";
import { SCOPE_WORDS } from "@/components/customer-menu/tableSessionApi";
import VegMark from "@/components/customer-menu/VegMark";
import { TableGate } from "@/components/customer-menu/TableGate";
import { TableStatusBar } from "@/components/customer-menu/TableStatusBar";
import { VisitEnded } from "@/components/customer-menu/VisitEnded";
import { browserTabStore, forgetLeftNote, leftNoteFor, loadLeftNote, type LeftNote } from "@/components/customer-menu/visitNote";
import { useOrderList } from "@/components/customer-menu/useOrderList";
import { useSharedOrder } from "@/components/customer-menu/useSharedOrder";
import { lineToStep } from "@/components/customer-menu/tableSessionApi";
import {
  useLiveMenu,
  withLiveAvailability,
} from "@/components/customer-menu/useSoldOut";
import { MenuItem } from "@/lib/types/menu";
import { PublicMenuData } from "@/lib/types/table-management";
import { hasMenuPhoto } from "@/lib/utils/image-url";
import { transformDatabaseToCustomerMenu } from "@/lib/utils/menu-transform";
import { cn } from "@/lib/utils";

interface CustomerMenuClientProps {
  menuData: PublicMenuData;
  /** The table's public token. When given, the menu checks for sold-out dishes while it is open. */
  token?: string;
  /**
   * The restaurant's own menu, at no table (plan next-party 3.8): where a phone goes when its visit ended. The dishes
   * and prices only: no table, no adding, no list, no call for a waiter. It checks sold-out dishes by restaurant.
   */
  viewOnly?: boolean;
}

type View = "photos" | "list" | "text";

// One button steps through the views in this order; its icon shows the view on screen.
const VIEWS: { value: View; label: string; icon: typeof LayoutGrid }[] = [
  { value: "list", label: "List", icon: LayoutList },
  { value: "photos", label: "Photos", icon: LayoutGrid },
  { value: "text", label: "Text only", icon: List },
];

const VIEW_KEY = "tzs-menu-view";

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2 focus-visible:ring-offset-screen";

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Height of the Food / Drinks row (h-11), which folds away while scrolling down. */
const GROUP_ROW_H = 44;

export default function CustomerMenuClient({
  menuData,
  token,
  viewOnly = false,
}: CustomerMenuClientProps) {
  const transformed = useMemo(
    () => transformDatabaseToCustomerMenu(menuData),
    [menuData],
  );
  const { restaurant } = transformed;

  // The live answer wins over the cached page: the dishes that are sold out (listed last), and whether ordering
  // from the phone is on and paused.
  const { soldOutIds, ordering: liveOrdering, unavailable } = useLiveMenu(token, viewOnly ? menuData.restaurant.id : undefined);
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

  // Where the platform has switched ordering from phones on for this restaurant, the list is the table's shared
  // one (the server keeps it). Where it has not, nothing can be ordered from the phone: the guest still builds
  // "Your picks", a list kept on this phone to show the waiter, and a notice says plainly that ordering is not here.
  const orderingEnabled = !viewOnly && (liveOrdering ? liveOrdering.enabled : menuData.restaurant.ordering_enabled === true);
  const orderingPaused = orderingEnabled && liveOrdering?.paused === true;
  // "Call a waiter": the owner's switch, learned from the live poll (the cached page does not carry it).
  const waiterCallOn = !viewOnly && liveOrdering?.waiterCall === true;
  // A dish can be marked to take away only on the table's shared list, and only where takeaway is switched on (learned
  // from the live poll: the cached page does not carry it).
  const canToGo = orderingEnabled && !orderingPaused && liveOrdering?.toGo === true;
  const waiter = useWaiterCall(token ?? "", waiterCallOn && !!token);
  const ownList = useOrderList(token, menuItems);
  const tableList = useSharedOrder(token, menuItems, orderingEnabled, menuData.table.id);
  const order = orderingEnabled ? tableList : ownList;
  const showList = !viewOnly && hasList(order);
  // The visit this tab was in is over: only the thank-you is shown, every other sheet and bar is closed.
  const visitEnded = Boolean(tableList.visitEnded);
  // After a visit ended, the restaurant's menu says so once, until the guest closes it.
  const [leftNote, setLeftNote] = useState<LeftNote | null>(null);
  useEffect(() => {
    if (!viewOnly) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one read of this tab's storage on mount
    setLeftNote(leftNoteFor(loadLeftNote(browserTabStore()), menuData.restaurant.id));
  }, [viewOnly, menuData.restaurant.id]);
  const [orderOpen, setOrderOpen] = useState(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);

  // Food and Drinks are the two pages of the menu, each with its own categories (people pick
  // food, then turn to drinks). Only shown when the menu has both kinds.
  const hasBothKinds =
    sections.some((s) => s.kind === "drink") && sections.some((s) => s.kind === "food");
  const [group, setGroup] = useState<"food" | "drink">("food");
  const groupSections = useMemo(
    () => (hasBothKinds ? sections.filter((s) => s.kind === group) : sections),
    [sections, hasBothKinds, group],
  );
  const [pendingJump, setPendingJump] = useState<string | null>(null);

  // List unless the customer picked another view before (remembered on this phone).
  const [view, setView] = useState<View>("list");
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(VIEW_KEY);
      if (stored === "photos" || stored === "list" || stored === "text") {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- one read of browser storage on mount
        setView(stored);
      }
    } catch {
      // Storage blocked: the default view is fine.
    }
  }, []);
  const [viewNote, setViewNote] = useState<string | null>(null);
  const noteTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(noteTimer.current), []);
  const viewIndex = Math.max(0, VIEWS.findIndex((v) => v.value === view));
  const currentView = VIEWS[viewIndex];
  const nextView = VIEWS[(viewIndex + 1) % VIEWS.length];
  const CurrentViewIcon = currentView.icon;
  const cycleView = () => {
    setView(nextView.value);
    // A short note names the new view, since an icon alone can be a puzzle.
    setViewNote(`${nextView.label} view`);
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setViewNote(null), 1400);
    try {
      window.localStorage.setItem(VIEW_KEY, nextView.value);
    } catch {
      // Storage blocked: the choice lasts for this visit.
    }
  };

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [vegOnly, setVegOnly] = useState(false);
  const [selectedItem, setSelectedItem] = useState<MenuItem | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const openItem = (item: MenuItem) => {
    openerRef.current = document.activeElement as HTMLElement | null;
    setSelectedItem(item);
  };
  const [stickyHeight, setStickyHeight] = useState(0);

  const stickyRef = useRef<HTMLDivElement>(null);
  const chipRowRef = useRef<HTMLDivElement>(null);
  // While a tab tap is scrolling the page, ignore the scroll-spy so the
  // highlight doesn't flicker through the sections in between.
  const jumpingRef = useRef(false);

  const query = searchTerm.trim().toLowerCase();
  const isSearching = searchOpen && query.length > 0;

  // While the guest scrolls down through the dishes, the big Food / Drinks row folds away to
  // give the dishes more room; scrolling up (or reaching the top) brings it back. The header
  // keeps its place in the page and only its painted part shrinks, so nothing below it jumps.
  const [compact, setCompact] = useState(false);
  const collapsed = compact && hasBothKinds && !isSearching;
  // What the header covers right now (GROUP_ROW_H less when folded): scroll offsets use this.
  const headerHeight = collapsed ? stickyHeight - GROUP_ROW_H : stickyHeight;

  // "Veg" helps only when the menu has both veg and non-veg dishes.
  const showVegFilter =
    menuItems.some((i) => i.isVeg === true) && menuItems.some((i) => i.isVeg === false);
  const vegActive = vegOnly && showVegFilter;

  const matchesVeg = useCallback(
    (item: MenuItem) => !vegActive || item.isVeg === true,
    [vegActive],
  );

  const withVeg = useCallback(
    (list: typeof sections) =>
      list
        .map((s) => ({ ...s, items: s.items.filter(matchesVeg) }))
        .filter((s) => s.items.length > 0),
    [matchesVeg],
  );
  const visibleSections = useMemo(() => withVeg(groupSections), [withVeg, groupSections]);
  // Every category of both kinds, for the Menu sheet.
  const allSections = useMemo(() => withVeg(sections), [withVeg, sections]);
  // The other page, for the link at the end of this one.
  const otherGroup = group === "food" ? "drink" : "food";
  const otherSectionNames = allSections
    .filter((s) => s.kind === otherGroup)
    .map((s) => s.name)
    .join(", ");

  const [activeSection, setActiveSection] = useState(visibleSections[0]?.id ?? "");

  const searchResults = useMemo(
    () =>
      isSearching
        ? menuItems.filter(
            (item) =>
              // Search keeps to the Veg filter, like the lists being browsed.
              matchesVeg(item) &&
              (item.name.toLowerCase().includes(query) ||
                item.description.toLowerCase().includes(query)),
          )
        : [],
    [isSearching, menuItems, query, matchesVeg],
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

  useEffect(() => {
    let lastY = window.scrollY;
    let frame = 0;
    const update = () => {
      frame = 0;
      const y = window.scrollY;
      // A tab tap's own scroll doesn't fold or unfold the header (its target is already set).
      if (jumpingRef.current) {
        lastY = y;
        return;
      }
      if (y < 120) {
        setCompact(false);
        lastY = y;
        return;
      }
      // Small moves add up until they make a clear direction, so a jittery thumb doesn't flicker it.
      if (Math.abs(y - lastY) < 8) return;
      setCompact(y > lastY);
      lastY = y;
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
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
      const line = headerHeight + 24;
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
  }, [isSearching, headerHeight, visibleSections]);

  // Keep the active tab visible inside the horizontally scrolling tab row. The row only follows
  // the page: when the customer scrolls the row by hand to look at the categories, it stays put.
  useEffect(() => {
    const row = chipRowRef.current;
    const chip = row?.querySelector<HTMLElement>(`[data-chip="${activeSection}"]`);
    if (!row || !chip) return;
    // Set while the row is moving because we moved it; a hand scroll never sets it.
    let followingPage = false;
    const ensureVisible = () => {
      const pad = 48;
      const left = chip.offsetLeft;
      const right = left + chip.offsetWidth;
      const viewLeft = row.scrollLeft;
      const viewRight = viewLeft + row.clientWidth;
      // Only move the row when the tab is (nearly) out of view.
      if (left >= viewLeft + pad && right <= viewRight - pad) return;
      if (left < viewLeft + pad && viewLeft === 0) return;
      const target = left - row.clientWidth / 2 + chip.offsetWidth / 2;
      followingPage = true;
      // During a tab-tap jump the page is already smooth-scrolling; a second smooth
      // scroll on the tab row would cancel it in Chromium, so move the row instantly.
      row.scrollTo({
        left: Math.max(0, target),
        behavior: prefersReducedMotion() || jumpingRef.current ? "auto" : "smooth",
      });
    };
    ensureVisible();
    // A row scroll we started for an earlier section can finish after this check and leave the
    // active tab off screen, so check once more when our own scroll ends. A customer's own
    // swipe through the row is left alone.
    const onScrollEnd = () => {
      if (!followingPage) return;
      followingPage = false;
      ensureVisible();
      followingPage = false;
    };
    const onHand = () => {
      followingPage = false;
    };
    row.addEventListener("scrollend", onScrollEnd);
    row.addEventListener("touchstart", onHand, { passive: true });
    row.addEventListener("wheel", onHand, { passive: true });
    row.addEventListener("pointerdown", onHand);
    return () => {
      row.removeEventListener("scrollend", onScrollEnd);
      row.removeEventListener("touchstart", onHand);
      row.removeEventListener("wheel", onHand);
      row.removeEventListener("pointerdown", onHand);
    };
  }, [activeSection]);

  const jumpTimerRef = useRef<number | undefined>(undefined);
  const jumpTo = (id: string) => {
    const el = document.getElementById(`section-${id}`);
    if (!el) return;
    setActiveSection(id);
    jumpingRef.current = true;
    // Page scroll is computed, not scrollIntoView: a smooth scrollIntoView gets
    // cancelled when the tab row starts its own smooth scroll in the same frame.
    const top = el.getBoundingClientRect().top + window.scrollY - headerHeight - 8;
    window.scrollTo({
      top: Math.max(0, top),
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
    // A newer tap restarts the lock: an older timer must not end it halfway through this jump.
    window.clearTimeout(jumpTimerRef.current);
    jumpTimerRef.current = window.setTimeout(() => (jumpingRef.current = false), 800);
  };

  // Each page remembers where the customer was, so Food -> Drinks -> Food comes back to the
  // same category.
  const lastSectionRef = useRef<Record<string, string>>({});
  const switchGroup = (next: "food" | "drink") => {
    if (next === group) return;
    lastSectionRef.current[group] = activeSection;
    setGroup(next);
    chipRowRef.current?.scrollTo({ left: 0 });
    // Back to where the guest was on that page, unless the Veg filter now hides that category:
    // then the page starts at its top, on its first category still shown.
    const shown = withVeg(sections.filter((s) => s.kind === next));
    const back = lastSectionRef.current[next];
    if (back && shown.some((s) => s.id === back)) {
      setPendingJump(back);
    } else {
      setActiveSection(shown[0]?.id ?? "");
      window.scrollTo({ top: 0, behavior: "auto" });
    }
  };

  // A category picked in All categories may be on the other page: turn to it first, then jump
  // once its section is on the screen.
  const pickCategory = (id: string) => {
    setCategoriesOpen(false);
    const kind = sections.find((s) => s.id === id)?.kind;
    if (hasBothKinds && kind && kind !== group) {
      lastSectionRef.current[group] = activeSection;
      setGroup(kind);
    }
    setPendingJump(id);
  };
  useEffect(() => {
    if (!pendingJump) return;
    // Wait a frame for the sheet to release the page's scroll lock.
    const timer = window.setTimeout(() => {
      jumpTo(pendingJump);
      setPendingJump(null);
    }, 60);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- jumpTo reads the latest layout itself
  }, [pendingJump, visibleSections]);

  // The input is always in the page (hidden until opened) so it can take focus inside the tap
  // itself; phones only open the keyboard for a focus that happens during the tap.
  const openSearch = () => {
    setSearchOpen(true);
    searchInputRef.current?.focus();
  };
  const closeSearch = () => {
    setSearchOpen(false);
    setSearchTerm("");
    searchInputRef.current?.blur();
  };

  const addOne = (item: MenuItem) => order.add(item.id, null, 1);
  // The row's stepper shows the dish's total across its lines (with and without notes), so a
  // change is applied as a step to one line: the plain one if there is one, else the newest.
  const changeQty = (item: MenuItem, qty: number) => {
    // On the table's list only the guest's own lines are theirs to step.
    const own = order.lines.filter((l) => l.itemId === item.id && l.size === null && l.mine !== false);
    const line = lineToStep(own);
    if (!line) return;
    const total = own.reduce((sum, l) => sum + l.qty, 0);
    order.setQty(line.key, line.qty + (qty - total));
  };

  const tableNumber = menuData.table.table_number;
  let dishIndex = 0;

  const dishProps = (item: MenuItem) => ({
    item,
    qty: order.qtyByItem.get(item.id) ?? 0,
    // On the table's shared list the counter is the guest's own quantity, not the table's (audit F13).
    quantityLabel: order.shared ? SCOPE_WORDS.yours : undefined,
    onSelect: openItem,
    onAdd: addOne,
    onChange: changeQty,
    prioritizeImage: dishIndex++ < 4,
    viewOnly,
  });

  const renderDishes = (items: MenuItem[]) =>
    view === "photos" ? (
      <ul className="mt-3 grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3">
        {items.map((item) => (
          <li key={item.id}>
            <DishCard {...dishProps(item)} />
          </li>
        ))}
      </ul>
    ) : view === "text" ? (
      <ul className="mt-1 divide-y divide-stone-100">
        {items.map((item) => (
          <li key={item.id}>
            <DishLine {...dishProps(item)} />
          </li>
        ))}
      </ul>
    ) : (
      <ul className="mt-1 divide-y divide-stone-100">
        {items.map((item) => (
          <li key={item.id}>
            <MenuItemRow {...dishProps(item)} />
          </li>
        ))}
      </ul>
    );

  // The restaurant's subscription ended while this menu was open. The poll goes on, so the menu comes back by itself.
  if (unavailable) return <MenuUnavailable />;

  return (
    <div
      className="font-menu min-h-screen bg-screen text-text selection:bg-copper-100 selection:text-copper-900"
      style={{ ["--sticky-h" as string]: `${headerHeight}px` }}
    >
      <div className="mx-auto max-w-2xl">
        {/* One sticky bar: who and where, the tools, and the categories */}
        <div
          ref={stickyRef}
          className="pointer-events-none sticky top-0 z-30"
        >
          {/* The bar's surface, drawn separately so it can shrink when the Food / Drinks row folds
              away; the bit of the header it uncovers lets taps through to the dishes. */}
          <div
            aria-hidden
            className={cn(
              // Slides up rather than resizing: a transform stays smooth on phones, a height doesn't.
              "absolute inset-0 -z-10 border-b border-stone-200 bg-screen/95 backdrop-blur-md transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none supports-[backdrop-filter]:bg-screen/85",
              collapsed && "-translate-y-11",
            )}
          />
          <div className="pointer-events-auto relative flex min-h-16 items-center px-4 py-2">
            <div
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2.5 transition-opacity duration-150",
                searchOpen && "pointer-events-none opacity-0",
              )}
              aria-hidden={searchOpen || undefined}
            >
              <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-copper-50">
                {menuData.restaurant.logo_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={menuData.restaurant.logo_url}
                    alt=""
                    className="size-full object-cover"
                  />
                ) : (
                  <UtensilsCrossed className="size-5 text-copper-700" aria-hidden />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <h1 className="line-clamp-2 break-words text-lg font-bold leading-[1.2] tracking-[-0.01em] text-text">
                  {restaurant.name}
                </h1>
                {!viewOnly && (
                  <p className="mt-0.5 text-[0.8125rem] leading-tight text-stone-500">
                    Table {tableNumber}
                  </p>
                )}
              </div>

              {/* The tools sit close together at the right edge, leaving the name all the room. */}
              <div className="-mr-2.5 flex shrink-0 items-center">
              {showVegFilter && (
                <button
                  type="button"
                  aria-pressed={vegActive}
                  onClick={() => setVegOnly((v) => !v)}
                  tabIndex={searchOpen ? -1 : undefined}
                  className={cn(
                    "relative ml-1 flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[0.8125rem] font-semibold transition-colors before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-['']",
                    vegActive
                      ? "bg-green-700 text-white"
                      : "text-green-800 ring-1 ring-inset ring-green-700/40 hover:ring-green-700",
                    focusRing,
                  )}
                >
                  <VegMark isVeg decorative className={vegActive ? "border-white" : undefined} />
                  Veg
                </button>
              )}
              <button
                type="button"
                onClick={openSearch}
                aria-label="Search the menu"
                tabIndex={searchOpen ? -1 : undefined}
                className={cn(
                  "flex size-10 shrink-0 items-center justify-center rounded-md text-stone-800 hover:text-copper-800",
                  focusRing,
                )}
              >
                <Search className="size-[1.375rem]" strokeWidth={1.75} aria-hidden />
              </button>
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={cycleView}
                  aria-label={`${currentView.label} view. Tap for ${nextView.label} view`}
                  tabIndex={searchOpen ? -1 : undefined}
                  className={cn(
                    "flex size-10 items-center justify-center rounded-md text-stone-800 hover:text-copper-800",
                    focusRing,
                  )}
                >
                  <CurrentViewIcon className="size-[1.375rem]" strokeWidth={1.75} aria-hidden />
                </button>
                <span
                  aria-live="polite"
                  className={cn(
                    "pointer-events-none absolute right-1 top-full z-10 mt-1 whitespace-nowrap rounded-md bg-text px-2 py-1 text-xs font-medium text-white transition-opacity duration-200",
                    viewNote ? "opacity-100" : "opacity-0",
                  )}
                >
                  {viewNote}
                </span>
              </div>
              </div>
            </div>

            {/* Search field, laid over the bar while open */}
            <div
              className={cn(
                "absolute inset-x-4 top-1/2 flex -translate-y-1/2 items-center gap-2 transition-opacity duration-150",
                searchOpen ? "opacity-100" : "pointer-events-none opacity-0",
              )}
              aria-hidden={!searchOpen || undefined}
            >
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute left-4 top-1/2 size-[1.125rem] -translate-y-1/2 text-stone-500"
                  aria-hidden
                />
                <input
                  ref={searchInputRef}
                  type="search"
                  inputMode="search"
                  enterKeyHint="search"
                  placeholder="Search the menu"
                  aria-label="Search the menu"
                  tabIndex={searchOpen ? undefined : -1}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && closeSearch()}
                  className="h-11 w-full appearance-none rounded-full border border-stone-300 bg-white pl-11 pr-11 text-base text-text placeholder:text-stone-500 transition-colors focus:border-copper-700 focus:outline-none [&::-webkit-search-cancel-button]:hidden"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchTerm("");
                      searchInputRef.current?.focus();
                    }}
                    aria-label="Clear search"
                    className={cn(
                      "absolute right-0 top-0 flex size-11 items-center justify-center rounded-full text-stone-500 hover:text-text",
                      focusRing,
                    )}
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={closeSearch}
                tabIndex={searchOpen ? undefined : -1}
                className={cn(
                  "-mr-1 h-11 shrink-0 rounded-md px-1 text-[0.9375rem] font-medium text-copper-800",
                  focusRing,
                )}
              >
                Cancel
              </button>
            </div>
          </div>

          {!isSearching && hasBothKinds && (
            // The two pages of the menu: big, so they read as a level above the categories.
            <div
              role="group"
              aria-label="Food or drinks"
              aria-hidden={collapsed || undefined}
              inert={collapsed}
              className={cn(
                // Cut away from the bottom up in step with the categories sliding up (same
                // distance, time and curve), so the see-through bar never shows the two overlap.
                "flex gap-3 px-4 transition-[clip-path,opacity] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
                collapsed
                  ? "pointer-events-none opacity-0 [clip-path:inset(0_0_100%_0)]"
                  : "pointer-events-auto opacity-100 [clip-path:inset(0_0_0_0)]",
              )}
            >
              {(["food", "drink"] as const).map((value) => {
                const active = group === value;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => switchGroup(value)}
                    // A page title, not a tab: no underline (that belongs to the categories). The
                    // page you're on is big and dark; the other sits back, smaller and pale.
                    className={cn(
                      "flex h-11 items-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700",
                      active ? "cursor-default" : "group/page",
                    )}
                  >
                    <span
                      className={cn(
                        "flex origin-left items-center gap-1 text-2xl font-extrabold tracking-[-0.03em] transition-[color,transform] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
                        active
                          ? "scale-100 text-text"
                          : "scale-[0.8] text-stone-400 group-hover/page:text-stone-500",
                      )}
                    >
                      {/* Scales with the words, so the page you're on stays the bigger one without relying on colour.
                          Left out below 340px, where the row also holds "Call waiter" and would run off the screen. */}
                      <KindIcon kind={value} className="size-5 shrink-0 max-[339px]:hidden" />
                      {value === "food" ? "Food" : "Drinks"}
                    </span>
                  </button>
                );
              })}
              {/* Call a waiter, at the row's right end: in the sticky header, so it is there wherever the guest is. */}
              {waiterCallOn && <CallWaiterPill waiter={waiter} />}
            </div>
          )}

          {!isSearching && visibleSections.length > 0 && (
            <nav
              aria-label="Menu categories"
              className={cn(
                "pointer-events-auto flex items-stretch transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
                collapsed && "-translate-y-11",
              )}
            >
              <div
                ref={chipRowRef}
                className="relative flex min-w-0 flex-1 overflow-x-auto pl-1 pr-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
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
                        "relative h-12 shrink-0 whitespace-nowrap px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-copper-700",
                        active
                          ? "font-semibold text-copper-800"
                          : "font-medium text-stone-500 hover:text-text",
                      )}
                    >
                      {section.name}
                      <span
                        aria-hidden
                        className={cn(
                          "absolute inset-x-3 bottom-0 h-[3px] rounded-t-full bg-copper-700 transition-opacity duration-200",
                          active ? "opacity-100" : "opacity-0",
                        )}
                      />
                    </button>
                  );
                })}
              </div>
              {allSections.length > 1 && (
                // Pinned at the end of the row: every category, food and drinks, in one list.
                <button
                  type="button"
                  onClick={() => setCategoriesOpen(true)}
                  aria-haspopup="dialog"
                  aria-label="All categories"
                  className="relative flex h-12 shrink-0 items-center gap-1 pl-3.5 pr-4 text-sm font-semibold text-text shadow-[-10px_0_12px_-6px_rgba(251,254,249,1)] before:absolute before:left-0 before:top-1/2 before:h-5 before:w-px before:-translate-y-1/2 before:bg-stone-200 before:content-[''] hover:text-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-copper-700"
                >
                  All
                  <ChevronDown className="size-4" strokeWidth={2.25} aria-hidden />
                </button>
              )}
            </nav>
          )}
        </div>

        {/* A menu without both food and drinks has no Food / Drinks row: the call is a row of its own here. */}
        {waiterCallOn && !hasBothKinds && <CallWaiterRow waiter={waiter} />}
        {/* The popup both open: in the middle of the screen, over a dimmed menu. */}
        {waiterCallOn && !visitEnded && <CallWaiterDialog waiter={waiter} tableNumber={tableNumber} />}
        {orderingPaused && (
          <p
            role="status"
            className="font-menu mx-4 mt-3 rounded-2xl bg-copper-50 px-4 py-3 text-sm font-semibold text-copper-900"
          >
            Ordering is paused, please ask the owner. You can still look at the menu.
          </p>
        )}
        {leftNote && (
          <div
            role="status"
            className="font-menu mx-4 mt-3 flex items-start gap-3 rounded-2xl bg-copper-50 px-4 py-3 text-sm text-copper-900"
          >
            <p className="min-w-0 flex-1">
              Your visit at Table {leftNote.tableNumber} has ended. To order again, scan the QR code on your table.
            </p>
            <button
              type="button"
              onClick={() => {
                forgetLeftNote(browserTabStore());
                setLeftNote(null);
              }}
              aria-label="Close"
              className={cn("-mr-1 -mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full text-copper-800 hover:bg-copper-100", focusRing)}
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>
        )}
        <main className={cn("px-4", showList ? "pb-24" : "pb-6")}>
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
                  onAction={() => {
                    setSearchTerm("");
                    searchInputRef.current?.focus();
                  }}
                />
              ) : (
                renderDishes(searchResults)
              )}
            </section>
          ) : visibleSections.length === 0 ? (
            <EmptyState
              title={vegActive ? "No vegetarian dishes here" : "The menu is being updated"}
              body={
                vegActive
                  ? "Turn off Veg to see everything."
                  : "Please ask your waiter what's available today."
              }
              action={vegActive ? "Show everything" : undefined}
              onAction={() => setVegOnly(false)}
            />
          ) : (
            <>
              {visibleSections.map((section, index) => (
                <section
                  key={section.id}
                  id={`section-${section.id}`}
                  data-section={section.id}
                  aria-labelledby={`heading-${section.id}`}
                  className={cn(
                    "scroll-mt-[calc(var(--sticky-h)+0.5rem)]",
                    index === 0 ? "pt-6" : "mt-6 border-t-8 border-stone-100 pt-7",
                  )}
                >
                  {/* Category: big and heavy, so it never reads as one more dish. */}
                  <h2
                    id={`heading-${section.id}`}
                    className="flex items-baseline justify-between gap-3 text-[1.375rem] font-extrabold leading-tight tracking-[-0.025em] text-text"
                  >
                    {section.name}
                    <span className="text-[0.8125rem] font-medium tracking-normal text-stone-400">
                      {section.items.length} {section.items.length === 1 ? "item" : "items"}
                    </span>
                  </h2>
                  {renderDishes(section.items)}
                </section>
              ))}

              {hasBothKinds && (
                // The end of one page points to the other, with a taste of what is there.
                <div className="mt-6 border-t-8 border-stone-100 pt-7">
                  <p className="text-[0.8125rem] font-medium text-stone-500">
                    {group === "food" ? "That’s all the food" : "That’s all the drinks"}
                  </p>
                  <button
                    type="button"
                    onClick={() => switchGroup(otherGroup)}
                    className={cn(
                      "group mt-3 flex w-full items-center gap-4 rounded-2xl bg-copper-50 py-4 pl-5 pr-4 text-left ring-1 ring-inset ring-copper-100 transition-colors hover:bg-copper-100/60 active:bg-copper-100",
                      focusRing,
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-[1.375rem] font-extrabold leading-tight tracking-[-0.025em] text-text">
                        {otherGroup === "drink" ? "Drinks" : "Food"}
                      </span>
                      <span className="mt-1 block truncate text-sm text-stone-600">
                        {otherSectionNames}
                      </span>
                    </span>
                    <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-copper-700 text-white transition-[background-color,transform] group-hover:bg-copper-800 group-active:scale-95">
                      <ArrowRight className="size-5" aria-hidden />
                    </span>
                  </button>
                </div>
              )}
            </>
          )}
        </main>

        <footer className="mt-6 border-t border-stone-200 px-4 py-8 text-center">
          <p className="text-sm text-stone-600">Thank you for dining with us.</p>
          <p className={cn("mt-4 text-xs text-stone-400", showList && "pb-20")}>
            Toh Zawa Sho · Powered by NabaTech
          </p>
        </footer>
      </div>

      {orderingEnabled && !visitEnded && (
        <>
          <TableStatusBar order={tableList} tableNumber={tableNumber} />
          <TableGate order={tableList} tableNumber={tableNumber} />
        </>
      )}
      {/* The visit this tab was in is over: thank the guests and leave the table (plan next-party 3.8). */}
      {tableList.visitEnded && (
        <VisitEnded
          restaurantName={restaurant.name}
          businessId={tableList.visitEnded.businessId}
          tableNumber={tableList.visitEnded.tableNumber}
          tableId={menuData.table.id}
        />
      )}
      {!viewOnly && !visitEnded && (
        <>
          <OrderBar
            order={order}
            orderingEnabled={orderingEnabled}
            gstRate={order.rates?.gst ?? menuData.restaurant.gst_rate}
            serviceChargeRate={order.rates?.service ?? menuData.restaurant.service_charge_rate}
            onOpen={() => setOrderOpen(true)}
          />
          <OrderSheet
            order={order}
            tableNumber={tableNumber}
            orderingEnabled={orderingEnabled}
            gstRate={order.rates?.gst ?? menuData.restaurant.gst_rate}
            serviceChargeRate={order.rates?.service ?? menuData.restaurant.service_charge_rate}
            open={orderOpen}
            onOpenChange={setOrderOpen}
            canToGo={canToGo}
            afterPicksNote={waiterCallOn ? <CallWaiterButton waiter={waiter} /> : null}
          />
        </>
      )}
      {/* Once the visit ended only the thank-you is open: no other sheet keeps the focus from it (review of #170). */}
      <CategorySheet
        open={categoriesOpen && !visitEnded}
        onOpenChange={setCategoriesOpen}
        categories={allSections.map((s) => ({
          id: s.id,
          name: s.name,
          kind: s.kind,
          count: s.items.length,
          // The first dish with a photo (an available one when there is one).
          image:
            (
              s.items.find((i) => i.isAvailable !== false && hasMenuPhoto(i.image)) ??
              s.items.find((i) => hasMenuPhoto(i.image))
            )?.image ?? "",
        }))}
        activeId={activeSection}
        initialKind={group}
        onPick={pickCategory}
      />
      <MenuItemSheet
        item={visitEnded ? null : selectedItem}
        onClose={() => setSelectedItem(null)}
        returnFocusRef={openerRef}
        ordering={orderingEnabled}
        viewOnly={viewOnly}
        canToGo={canToGo}
        onAdd={(item, size, qty, note, toGo) => order.add(item.id, size, qty, note, toGo)}
      />
    </div>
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
            "mt-5 h-11 rounded-xl bg-copper-700 px-5 text-sm font-medium text-white hover:bg-copper-800",
            focusRing,
          )}
        >
          {action}
        </button>
      )}
    </div>
  );
}
