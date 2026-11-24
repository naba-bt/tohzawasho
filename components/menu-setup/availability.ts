import toast from "react-hot-toast";
import { updateMenuItem } from "@/lib/actions/menu/actions";
import type { MenuItem, MenuItemSize } from "@/lib/types/menu-management";

// The shape the menu page passes around for a dish (a database item with its sizes).
export interface DatabaseMenuItem {
  id: string;
  name: string;
  description?: string;
  image_url?: string;
  is_available: boolean;
  is_vegetarian: boolean | null; // null = no preference, true = vegetarian, false = non-vegetarian
  has_multiple_sizes: boolean;
  sizes?: Array<{
    id: string;
    size_name: string;
    price: number;
  }>;
}

// Sold out / available again. The dish row, the search results and the "Sold out today" list all use
// this one action, so they behave the same and tell the owner the same thing. Returns the saved dish,
// or null if it did not save (the toast has already said so).
export async function setItemAvailability(
  item: Pick<DatabaseMenuItem, "id" | "name" | "is_available">,
): Promise<(MenuItem & { sizes: MenuItemSize[] }) | null> {
  const makeAvailable = !item.is_available;
  try {
    const result = await updateMenuItem(item.id, { is_available: makeAvailable });
    if (result.success && result.item) {
      toast.success(makeAvailable ? `${item.name} is available again` : `${item.name} marked sold out`);
      return result.item;
    }
    toast.error(result.error ? `Could not update ${item.name}: ${result.error}` : `Could not update ${item.name}`);
  } catch (error) {
    console.error("Error updating availability:", error);
    toast.error(`Could not update ${item.name}. Try again.`);
  }
  return null;
}
