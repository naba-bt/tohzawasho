// lib/types/menu.ts
export interface MenuItem {
  id: string;
  name: string;
  description: string;
  price: { [key: string]: number };
  sizes: string[];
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
