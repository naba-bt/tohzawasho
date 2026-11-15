// app/t/[token]/client.tsx
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Search, UtensilsCrossed, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import MenuItemCard from "@/components/customer-menu/MenuItemCard";
import MenuItemModal from "@/components/customer-menu/MenuItemModal";
import { MenuItem } from "@/lib/types/menu";
import { PublicMenuData } from "@/lib/types/table-management";
import { transformDatabaseToCustomerMenu } from "@/lib/utils/menu-transform";

interface CustomerMenuClientProps {
  menuData: PublicMenuData;
  /** The table's public token. When given, the menu checks for sold-out dishes while it is open. */
  token?: string;
}

// How often an open menu asks which dishes are sold out. The page itself is cached for 15
// minutes, so without this a "Sold out" change could take that long to show.
const AVAILABILITY_POLL_MS = 20_000;

export default function CustomerMenuClient({
  menuData,
  token,
}: CustomerMenuClientProps) {
  // Transform database format to your existing component format
  const transformed = useMemo(
    () => transformDatabaseToCustomerMenu(menuData),
    [menuData],
  );
  const { restaurant, categories } = transformed;
  const cachedMenuItems = transformed.menuItems;

  // Sold-out ids from the live endpoint; null until the first answer, so the cached page is
  // what shows meanwhile (and what keeps showing if the endpoint cannot be reached).
  const [soldOutIds, setSoldOutIds] = useState<Set<string> | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const response = await fetch(
          `/api/t/${encodeURIComponent(token)}/availability`,
          { cache: "no-store" },
        );
        if (!response.ok) return;
        const body = (await response.json()) as { soldOut?: unknown };
        if (!cancelled && Array.isArray(body.soldOut)) {
          setSoldOutIds(new Set(body.soldOut.map(String)));
        }
      } catch {
        // Keep what is already on screen.
      }
    };

    load();
    const timer = setInterval(load, AVAILABILITY_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [token]);

  // Live answer wins over the cached page; sold-out dishes are listed after the available ones.
  const menuItems = useMemo(() => {
    const live = soldOutIds
      ? cachedMenuItems.map((item) => ({
          ...item,
          isAvailable: !soldOutIds.has(item.id),
        }))
      : cachedMenuItems;
    return [
      ...live.filter((item) => item.isAvailable !== false),
      ...live.filter((item) => item.isAvailable === false),
    ];
  }, [cachedMenuItems, soldOutIds]);

  const [searchTerm, setSearchTerm] = useState("");
  const [activeCategory, setActiveCategory] = useState("all");
  const [vegFilter, setVegFilter] = useState<"all" | "veg" | "non-veg">("all");
  const [selectedItem, setSelectedItem] = useState<MenuItem | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSearchFocused, setIsSearchFocused] = useState(false);

  // When searching, bypass category and veg filters — search all items
  const isSearching = searchTerm.trim().length > 0;

  // Items in the active category (used to decide if veg/non-veg buttons should be enabled)
  const categoryItems =
    activeCategory === "all"
      ? menuItems
      : menuItems.filter((item) => item.category === activeCategory);
  const hasVegItems = categoryItems.some((item) => item.isVeg === true);
  const hasNonVegItems = categoryItems.some((item) => item.isVeg === false);
  // Buttons are only useful when there are BOTH veg and non-veg items to filter between
  const filtersEnabled = hasVegItems && hasNonVegItems;

  const filteredItems = isSearching
    ? menuItems.filter(
        (item) =>
          item.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
          item.description.toLowerCase().includes(searchTerm.toLowerCase()),
      )
    : menuItems.filter((item) => {
        const matchesCategory =
          activeCategory === "all" || item.category === activeCategory;
        // null (no preference) items only show when no filter is active
        const matchesVeg =
          vegFilter === "all" ||
          (vegFilter === "veg" && item.isVeg === true) ||
          (vegFilter === "non-veg" && item.isVeg === false);
        return matchesCategory && matchesVeg;
      });

  const handleItemClick = (item: MenuItem) => {
    if (!item.isAvailable) return;
    setSelectedItem(item);
    setIsModalOpen(true);
  };

  const isFirstRender = useRef(true);

  // A different category or Veg / Non-veg filter shows a different list, so start it from the
  // top instead of wherever the previous list was scrolled to.
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [activeCategory, vegFilter]);

  const handleCloseModal = () => {
    setIsModalOpen(false);
    setSelectedItem(null);
  };

  const handleCategoryChange = (value: string) => {
    setActiveCategory(value);
    setVegFilter("all");
  };

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header - Redesigned */}
      <div className="bg-white shadow-sm sticky top-0 z-40">
        <div className="px-4 py-5">
          {/* Top section with business logo and welcome message */}
          <div className="flex items-center gap-4 mb-4">
            <div className="flex items-center justify-center w-16 h-16 rounded-full shadow-lg overflow-hidden bg-primary/10 shrink-0">
              {menuData.restaurant.logo_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={menuData.restaurant.logo_url}
                  alt={menuData.restaurant.business_name}
                  className="h-full w-full object-cover"
                />
              ) : (
                <UtensilsCrossed className="h-7 w-7 text-primary" />
              )}
            </div>
            <div className="flex-1">
              <h1 className="text-base font-bold text-gray-900">
                Kuzu! Welcome to
              </h1>
              <p className="text-2xl font-semibold text-primary">
                {restaurant.name}
              </p>
            </div>
          </div>

          {/* Search Bar */}
          <div className="relative">
            <Search
              className={`absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 transition-colors ${
                isSearchFocused || searchTerm ? "text-primary" : "text-gray-400"
              }`}
            />
            <Input
              type="text"
              placeholder="Search for dishes..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onFocus={() => setIsSearchFocused(true)}
              onBlur={() => setIsSearchFocused(false)}
              className="pl-10 pr-10 bg-gray-50 border border-gray-300 rounded-full h-11 focus:bg-white focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
            {searchTerm && (
              <button
                onClick={() => setSearchTerm("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Category + Veg Filter Row — hidden while searching */}
        {!isSearching && (
          <div className="flex items-center gap-2 px-4 pb-4">
            {/* Category Dropdown */}
            <div className="flex-1 min-w-0">
              <Select
                value={activeCategory}
                onValueChange={handleCategoryChange}
              >
                <SelectTrigger className="w-full h-10 rounded-full border border-primary text-primary bg-white focus:ring-2 focus:ring-primary/20 text-sm font-medium">
                  <SelectValue placeholder="All Categories" />
                </SelectTrigger>
                <SelectContent className="bg-white max-h-64 overflow-y-auto">
                  {categories.map((category) => (
                    <SelectItem key={category.id} value={category.id}>
                      {category.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Veg / Non-Veg Toggle Pills */}
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                onClick={() =>
                  setVegFilter(vegFilter === "veg" ? "all" : "veg")
                }
                disabled={!filtersEnabled}
                className={`flex items-center gap-1.5 px-3 h-10 rounded-full text-sm font-medium border focus:outline-none ${
                  !filtersEnabled
                    ? "bg-white border-gray-200 text-gray-400 opacity-50 cursor-not-allowed"
                    : vegFilter === "veg"
                      ? "bg-green-500 border-green-500 text-white shadow-sm cursor-pointer"
                      : "bg-white border-gray-200 text-gray-600 cursor-pointer"
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-current opacity-90" />
                Veg
              </button>
              <button
                onClick={() =>
                  setVegFilter(vegFilter === "non-veg" ? "all" : "non-veg")
                }
                disabled={!filtersEnabled}
                className={`flex items-center gap-1.5 px-3 h-10 rounded-full text-sm font-medium border focus:outline-none ${
                  !filtersEnabled
                    ? "bg-white border-gray-200 text-gray-400 opacity-50 cursor-not-allowed"
                    : vegFilter === "non-veg"
                      ? "bg-red-500 border-red-500 text-white shadow-sm cursor-pointer"
                      : "bg-white border-gray-200 text-gray-600 cursor-pointer"
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-current opacity-90" />
                Non-veg
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Menu Items Grid */}
      <div className="px-4 py-4">
        {filteredItems.length === 0 ? (
          <div className="text-center py-12">
            <div className="text-gray-400 mb-2">
              <Search className="h-12 w-12 mx-auto" />
            </div>
            <h3 className="text-lg font-medium text-gray-600 mb-1">
              No items found
            </h3>
            <p className="text-sm text-gray-500">
              {searchTerm
                ? "Try searching with different keywords"
                : "No menu items available in this category"}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:gap-4">
            {filteredItems.map((item, index) => (
              <MenuItemCard
                key={item.id}
                item={item}
                onClick={() => handleItemClick(item)}
                prioritizeLoading={index < 4}
              />
            ))}
          </div>
        )}
      </div>

      {/* Menu Item Detail Modal */}
      <MenuItemModal
        item={selectedItem}
        isOpen={isModalOpen}
        onClose={handleCloseModal}
      />

      {/* Footer - Simplified */}
      <div className="bg-white border-t border-gray-200 mt-8">
        <div className="px-4 py-6">
          <div className="text-center space-y-3">
            <p className="text-primary font-medium">
              Thank you for dining with us!
            </p>
            <p className="text-gray-600 font-medium">Do visit us again</p>

            {/* Product and Company Info */}
            <div className="pt-4 border-t border-gray-100 space-y-1">
              <p className="text-primary font-medium text-sm">Toh Zawa Sho</p>
              <p className="text-gray-500 text-xs">Powered by NabaTech</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
