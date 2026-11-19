// lib/types/menu.ts
export interface MenuItem {
  id: string;
  name: string;
  description: string;
  price: { [key: string]: number };
  sizes: string[];
  /** Each size's id, by lowercase size name: the table's shared list names a dish by size id. */
  sizeIds?: { [key: string]: string };
  image: string;
  isVeg: boolean | null;
  isAvailable: boolean;
  /** Among the restaurant's most ordered dishes lately (see getPublicMenuData). */
  isPopular?: boolean;
  /** Food or drink, from the dish's category (picks the default picture). */
  kind?: "food" | "drink";
  category: string;
}

export interface Restaurant {
  id: string;
  name: string;
  logo: string;
  greeting: string;
}

export interface MenuCategory {
  id: string;
  name: string;
  active?: boolean;
}

export interface CartItem {
  id: string;
  name: string;
  size: string;
  price: number;
  quantity: number;
  image: string;
  isVeg: boolean | null;
}
