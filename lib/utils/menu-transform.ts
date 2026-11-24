// lib/utils/menu-transform.ts

import { MenuCategory, MenuItem, Restaurant } from "@/lib/types/menu";
import { PublicMenuData } from "@/lib/types/table-management";
import { normalizeMenuImageUrl } from "@/lib/utils/image-url";

export interface MenuSection {
  id: string;
  name: string;
  kind: "food" | "drink";
  items: MenuItem[];
}

export function transformDatabaseToCustomerMenu(menuData: PublicMenuData): {
  restaurant: Restaurant;
  categories: MenuCategory[];
  menuItems: MenuItem[];
  /** Categories with their items, in the owner's display order. Empty categories are left out. */
  sections: MenuSection[];
} {
  // Transform restaurant data
  const restaurant: Restaurant = {
    id: menuData.restaurant.id,
    name: menuData.restaurant.business_name,
    logo: menuData.restaurant.logo_url || "/tzs-logo.svg",
    greeting: "Kuzu! Toh kae chi ya?",
  };

  // Create categories array — "All Categories" pinned first, rest alphabetical
  const categories: MenuCategory[] = [
    { id: "all", name: "All Categories", active: true },
    ...menuData.menu.categories
      .map((cat) => ({ id: cat.id, name: cat.name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];

  // Transform menu items to match your existing interface
  const menuItems: MenuItem[] = [];

  menuData.menu.categories.forEach((category) => {
    category.items.forEach((item) => {
      // Transform sizes and prices
      const sizes = item.sizes.map((size) => size.size_name);
      const price: { [key: string]: number } = {};
      const sizeIds: { [key: string]: string } = {};

      // Create price object with size keys (lowercase for consistency)
      item.sizes.forEach((size) => {
        const sizeKey = size.size_name.toLowerCase();
        price[sizeKey] = size.price;
        sizeIds[sizeKey] = size.id;
      });

      // If only one size, also create a "regular" key for backward compatibility
      if (item.sizes.length === 1) {
        price.regular = item.sizes[0].price;
      }

      const transformedItem: MenuItem = {
        id: item.id,
        name: item.name,
        description: item.description || "",
        price,
        sizes,
        sizeIds,
        image: normalizeMenuImageUrl(item.image_url),
        isVeg: item.is_vegetarian ?? null,
        isAvailable: item.is_available ?? true,
        isPopular: item.is_popular ?? false,
        kind: category.kind === "drink" ? "drink" : "food",
        category: category.id,
      };

      menuItems.push(transformedItem);
    });
  });

  // Sections keep the owner's order (categories and items arrive sorted by display_order);
  // built before the alphabetical sort below, which only the flat list uses.
  const sections: MenuSection[] = menuData.menu.categories
    .map((category) => ({
      id: category.id,
      name: category.name,
      kind: category.kind === "drink" ? ("drink" as const) : ("food" as const),
      items: menuItems.filter((item) => item.category === category.id),
    }))
    .filter((section) => section.items.length > 0);

  // Sort all menu items alphabetically by name
  menuItems.sort((a, b) => a.name.localeCompare(b.name));

  return {
    restaurant,
    categories,
    menuItems,
    sections,
  };
}
