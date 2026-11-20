// Alphabetical order for the owner's menu management lists (categories, and the items inside each).
// Case and accents are ignored and numbers sort as numbers ("Item 2" before "Item 10"). This is only how the
// management screen lists things: display_order still decides how the customer menu is laid out.

export const byName = (a: { name: string }, b: { name: string }): number =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

export function sortMenuByName<T extends { name: string; items: { name: string }[] }>(categories: T[]): T[] {
  return [...categories].sort(byName).map((category) => ({ ...category, items: [...category.items].sort(byName) }));
}
