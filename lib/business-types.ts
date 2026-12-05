// The kinds of place an owner can pick, in one list for sign-up and for the Profile page. The values are what is
// stored: lower case, words joined with a hyphen (what sign-up has always saved).

export const BUSINESS_TYPES = [
  { value: "restaurant", label: "Restaurant" },
  { value: "cafe", label: "Café" },
  { value: "bar", label: "Bar" },
  { value: "bakery", label: "Bakery" },
  // Places that are two things at once.
  { value: "bar-restaurant", label: "Bar & Restaurant" },
  { value: "cafe-restaurant", label: "Café & Restaurant" },
  { value: "cafe-bakery", label: "Café & Bakery" },
  { value: "bakery-restaurant", label: "Bakery & Restaurant" },
  { value: "cafe-bar", label: "Café & Bar" },
] as const;

/** A saved value in the list's own form: "food_truck" (an older spelling) and "Food Truck" both become "food-truck". */
export function normaliseBusinessType(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase().replace(/[\s_]+/g, "-");
}

/** The name to show for a saved type: the list's label, or the value itself in words for one that is not in the list. */
export function businessTypeLabel(value: string | null | undefined): string {
  const v = normaliseBusinessType(value);
  const known = BUSINESS_TYPES.find((t) => t.value === v);
  if (known) return known.label;
  return v
    .split("-")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * The options for a select. A saved type that is not in the list (typed by hand in the past) is added, so the select
 * shows it and saving keeps that type. Saving does write it in the list's spelling (normaliseBusinessType): an older
 * "food_truck" is saved back as "food-truck".
 */
export function businessTypeOptions(current?: string): Array<{ value: string; label: string }> {
  const options: Array<{ value: string; label: string }> = BUSINESS_TYPES.map((t) => ({ ...t }));
  if (current && !options.some((o) => o.value === current)) {
    options.push({ value: current, label: businessTypeLabel(current) });
  }
  return options;
}
