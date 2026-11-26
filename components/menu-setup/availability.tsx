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
  /** Kept on the menu but not shown to guests. */
  is_hidden?: boolean;
  is_vegetarian: boolean | null; // null = no preference, true = vegetarian, false = non-vegetarian
  has_multiple_sizes: boolean;
  sizes?: Array<{
    id: string;
    size_name: string;
    price: number;
  }>;
}

type SavedDish = MenuItem & { sizes: MenuItemSize[] };

// Sold out / available again. The dish row, the search results and the "Sold out" list all use
// this one action, so they behave the same and tell the owner the same thing. Returns the saved dish,
// or null if it did not save (the toast has already said so).
//
// The success toast carries an Undo button for a few seconds, for a tap on the wrong dish. Undo saves
// the previous state and hands the dish to onChanged, so the page shows it again.
export async function setItemAvailability(
  item: Pick<DatabaseMenuItem, "id" | "name" | "is_available">,
  onChanged?: (dish: SavedDish) => void,
): Promise<SavedDish | null> {
  const makeAvailable = !item.is_available;
  try {
    const result = await updateMenuItem(item.id, { is_available: makeAvailable });
    if (result.success && result.item) {
      const message = makeAvailable ? `${item.name} is back in stock` : `${item.name} marked sold out`;
      toast(
        (t) => (
          <span className="flex items-center gap-3">
            <span>{message}</span>
            <button
              type="button"
              className="rounded px-2 py-1 text-sm font-semibold underline underline-offset-2"
              onClick={() => {
                toast.dismiss(t.id);
                void undoAvailability(item, onChanged);
              }}
            >
              Undo
            </button>
          </span>
        ),
        { duration: 6000 },
      );
      return result.item;
    }
    toast.error(result.error ? `Could not update ${item.name}: ${result.error}` : `Could not update ${item.name}`);
  } catch (error) {
    console.error("Error updating availability:", error);
    toast.error(`Could not update ${item.name}. Try again.`);
  }
  return null;
}

async function undoAvailability(
  item: Pick<DatabaseMenuItem, "id" | "name" | "is_available">,
  onChanged?: (dish: SavedDish) => void,
) {
  try {
    const result = await updateMenuItem(item.id, { is_available: item.is_available });
    if (result.success && result.item) {
      onChanged?.(result.item);
      toast.success(item.is_available ? `${item.name} is back in stock` : `${item.name} is sold out again`);
      return;
    }
  } catch (error) {
    console.error("Error undoing availability:", error);
  }
  toast.error(`Could not undo. ${item.name} stays as it is now.`);
}

// Hidden / live again. A hidden dish stays on the owner's menu but guests do not see it and cannot order it
// (it is not the same as sold out, which guests still see). Same shape as setItemAvailability: returns the
// saved dish or null, and the toast carries an Undo for a few seconds.
export async function setItemHidden(
  item: Pick<DatabaseMenuItem, "id" | "name" | "is_hidden">,
  onChanged?: (dish: SavedDish) => void,
): Promise<SavedDish | null> {
  const hide = !item.is_hidden;
  try {
    const result = await updateMenuItem(item.id, { is_hidden: hide });
    if (result.success && result.item) {
      const message = hide ? `${item.name} is hidden from guests` : `${item.name} is live again`;
      toast(
        (t) => (
          <span className="flex items-center gap-3">
            <span>{message}</span>
            <button
              type="button"
              className="rounded px-2 py-1 text-sm font-semibold underline underline-offset-2"
              onClick={() => {
                toast.dismiss(t.id);
                void undoHidden(item, onChanged);
              }}
            >
              Undo
            </button>
          </span>
        ),
        { duration: 6000 },
      );
      return result.item;
    }
    toast.error(result.error ? `Could not update ${item.name}: ${result.error}` : `Could not update ${item.name}`);
  } catch (error) {
    console.error("Error updating a hidden dish:", error);
    toast.error(`Could not update ${item.name}. Try again.`);
  }
  return null;
}

async function undoHidden(
  item: Pick<DatabaseMenuItem, "id" | "name" | "is_hidden">,
  onChanged?: (dish: SavedDish) => void,
) {
  try {
    const result = await updateMenuItem(item.id, { is_hidden: item.is_hidden === true });
    if (result.success && result.item) {
      onChanged?.(result.item);
      toast.success(item.is_hidden ? `${item.name} is hidden again` : `${item.name} is live again`);
      return;
    }
  } catch (error) {
    console.error("Error undoing hide:", error);
  }
  toast.error(`Could not undo. ${item.name} stays as it is now.`);
}
