// lib/menu/not-found.ts
// The two answers of a public menu read that mean "there is no such page": the restaurant or the table does not exist.
// Only these become a 404. Any other failure (the database timed out) is an error the page throws, so Next keeps the
// last good page and tries again on the next request, instead of keeping a 404 for a menu that exists (review of #170).
export const RESTAURANT_NOT_FOUND = "Restaurant not found";
export const TABLE_NOT_FOUND = "Table not found or inactive";

/** The restaurant exists, but its subscription has ended: guests see this and nothing else (docs/plans/subscription-plans.md, 9.5). */
export { MENU_UNAVAILABLE_MESSAGE as MENU_UNAVAILABLE } from "@/lib/plans/messages";

export const isMenuNotFound = (error: string | undefined): boolean =>
  error === RESTAURANT_NOT_FOUND || error === TABLE_NOT_FOUND;
