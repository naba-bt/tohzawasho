// components/customer-menu/price.ts
import { MenuItem } from "@/lib/types/menu";

export function formatPrice(amount: number): string {
  // Whole ngultrum as "Nu. 150"; taxes can have chhertum, shown as "Nu. 7.50".
  const cents = Number.isInteger(amount)
    ? {}
    : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  return `Nu. ${amount.toLocaleString("en-IN", cents)}`;
}

/** Lowest price and number of sizes, ignoring the "regular" alias the transform adds. */
export function priceSummary(item: MenuItem): { from: number; sizeCount: number } {
  const sizePrices = item.sizes
    .map((size) => item.price[size.toLowerCase()])
    .filter((p): p is number => typeof p === "number");
  const prices = sizePrices.length ? sizePrices : Object.values(item.price);
  return {
    from: prices.length ? Math.min(...prices) : 0,
    sizeCount: item.sizes.length,
  };
}

export function sizePrice(item: MenuItem, size: string): number | undefined {
  return item.price[size.toLowerCase()];
}
