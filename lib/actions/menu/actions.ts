"use server";

import { extractStoragePath } from "@/lib/storage/local";
import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
import {
  deleteFileFromSupabase,
  generateUniqueFileName,
  uploadFileToSupabase,
  validateMenuItemImage,
} from "@/lib/supabase/storage";
import {
  CreateMenuCategoryDTO,
  CreateMenuItemDTO,
  MenuCategory,
  MenuCategoryKind,
  MenuItem,
  MenuItemSize,
  MenuSetupData,
  MenuSetupStatus,
  UpdateMenuCategoryDTO,
  UpdateMenuItemDTO,
} from "@/lib/types/menu-management";
import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import { invalidateAvailability } from "@/lib/menu/availability";
import { requirePermission } from "@/lib/auth/roles";
import { auditContextFrom } from "@/lib/audit/context";
import { diffChanges, hasChanges } from "@/lib/audit/diff";
import { recordAuditAfter } from "@/lib/audit/record";
import { sortMenuByName } from "@/lib/utils/menu-sort";
import { isTemporaryImageUrl } from "@/lib/utils/image-url";
import { isValidPrice, MAX_PRICE } from "@/lib/utils/price-input";

// Templates whose categories belong under "Drinks" on the customer menu's Food / Drinks switch.
const DRINK_TEMPLATE_IDS = new Set([
  "cold-beverages",
  "hot-beverages",
  "alcoholic-beverages",
]);

function isMenuCategoryKind(value: unknown): value is MenuCategoryKind {
  return value === "food" || value === "drink";
}

function defaultCategoryKind(templateId?: string): MenuCategoryKind {
  return templateId && DRINK_TEMPLATE_IDS.has(templateId) ? "drink" : "food";
}

function invalidateMenuCache(businessId: string) {
  revalidateTag(`menu-${businessId}`, { expire: 0 });
  // Open customer menus poll the sold-out list; a menu change (including the sold-out toggle)
  // must reach them on the next poll, not after the short cache expires.
  invalidateAvailability(businessId);
}

// Bucket-relative file path from a stored storage URL
function extractFilePathFromUrl(url: string): string | null {
  return extractStoragePath(url);
}

// Tenancy is enforced here now that row-level security is gone: confirm the id belongs to
// the signed-in user's business before reading or changing it.
// The same check, returning what the audit record needs to say what changed (the row as it was).
async function loadCategory(
  categoryId: string,
  businessId: string,
): Promise<{ id: string; name: string; display_order: number | null } | null> {
  const { data } = await supabaseAdmin
    .from("menu_categories")
    .select("id, name, display_order")
    .eq("id", categoryId)
    .eq("business_id", businessId)
    .maybeSingle();
  return data ?? null;
}

async function ownsCategory(categoryId: string, businessId: string): Promise<boolean> {
  return !!(await loadCategory(categoryId, businessId));
}

interface LoadedItem {
  id: string;
  name: string;
  is_hidden: boolean | null;
  is_available: boolean | null;
  image_url: string | null;
}

async function loadItem(itemId: string, businessId: string): Promise<LoadedItem | null> {
  const { data } = await supabaseAdmin
    .from("menu_items")
    .select("id, name, is_hidden, is_available, image_url, menu_categories!inner(business_id)")
    .eq("id", itemId)
    .eq("menu_categories.business_id", businessId)
    .maybeSingle();
  return data ?? null;
}

// "Small 120, Large 180": how the sizes and prices read in the activity log.
const sizeSummary = (sizes: Array<{ size_name: string; price: number }> | null | undefined): string | null =>
  sizes && sizes.length > 0 ? sizes.map((s) => `${s.size_name} ${s.price}`).join(", ") : null;

async function sizesOf(itemId: string): Promise<Array<{ size_name: string; price: number }>> {
  const { data } = await supabaseAdmin
    .from("menu_item_sizes")
    .select("size_name, price, display_order")
    .eq("item_id", itemId)
    .order("display_order", { ascending: true });
  return (data ?? []) as Array<{ size_name: string; price: number }>;
}

// Upload menu item image to Supabase Storage
export async function uploadMenuItemImage(
  file: File,
): Promise<{ success: boolean; url?: string; error?: string }> {
  try {
    // Menu photos go with editing the menu (`menu:edit`): a kitchen, waiter or unknown role may not
    // put files in the menu-items bucket.
    const access = await requirePermission("menu:edit");
    if (!access.ok) return { success: false, error: access.error };
    const user = { id: access.userId };

    // Validate menu item image
    const validation = validateMenuItemImage(file);
    if (!validation.valid) {
      return { success: false, error: validation.error };
    }

    // Create a unique filename for menu items
    const uniqueFileName = generateUniqueFileName(file.name, `menu-${user.id}`);

    // Upload to Supabase Storage
    const uploadResult = await uploadFileToSupabase(
      file,
      "menu-items", // bucket name
      "", // no subfolder
      uniqueFileName,
      { cacheControl: "31536000" },
    );

    if (!uploadResult.success) {
      console.error("Supabase upload error:", uploadResult.error);
      return {
        success: false,
        error: uploadResult.error || "Failed to upload image",
      };
    }

    return {
      success: true,
      url: uploadResult.url,
    };
  } catch (error) {
    console.error("Error uploading menu item image:", error);
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to upload menu item image",
    };
  }
}

// Check if user has completed menu setup
export async function checkMenuSetupStatus(): Promise<{
  success: boolean;
  isSetupComplete: boolean;
  setupStatus?: MenuSetupStatus;
  error?: string;
}> {
  try {
    const access = await requirePermission("menu:view");
    if (!access.ok) {
      return { success: false, isSetupComplete: false, error: access.error };
    }
    const businessId = access.businessId;

    const getCachedSetupStatus = unstable_cache(
      async () => {
        const supabase = supabaseAdmin;
        const { data: setupStatus, error } = await supabase
          .from("menu_setup_status")
          .select("*")
          .eq("business_id", businessId)
          .single();

        if (error && error.code !== "PGRST116") {
          // PGRST116 is "not found" error
          throw error;
        }

        return {
          success: true,
          isSetupComplete: setupStatus?.is_setup_complete || false,
          setupStatus: setupStatus || undefined,
        };
      },
      [`menu-setup-status-${businessId}`],
      { revalidate: 300, tags: [`menu-${businessId}`] },
    );

    return await getCachedSetupStatus();
  } catch (error) {
    console.error("Error checking menu setup status:", error);
    return {
      success: false,
      isSetupComplete: false,
      error:
        error instanceof Error ? error.message : "Failed to check setup status",
    };
  }
}

// Create menu category
export async function createMenuCategory(data: CreateMenuCategoryDTO): Promise<{
  success: boolean;
  category?: MenuCategory;
  error?: string;
}> {
  try {
    const access = await requirePermission("menu:edit");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    if (data.kind !== undefined && !isMenuCategoryKind(data.kind)) {
      return { success: false, error: "Invalid category kind" };
    }

    const supabase = await createSupabaseServerClient();

    // A new category goes after the others on the customer menu, not in front of them: without an order of
    // its own it takes the next one up (the owner's list is alphabetical, so this only shows to guests).
    let displayOrder = data.display_order;
    if (displayOrder === undefined) {
      const { data: last } = await supabase
        .from("menu_categories")
        .select("display_order")
        .eq("business_id", businessId)
        .order("display_order", { ascending: false })
        .limit(1)
        .maybeSingle();
      displayOrder = (last?.display_order ?? -1) + 1;
    }

    const { data: category, error } = await supabase
      .from("menu_categories")
      .insert({
        business_id: businessId,
        name: data.name,
        description: data.description,
        display_order: displayOrder,
        template_id: data.template_id,
        kind: data.kind ?? defaultCategoryKind(data.template_id),
      })
      .select()
      .single();

    if (error) throw error;

    // Best effort and after the response (plan 5.2): the menu goes through the pgrest client, which cannot share a transaction.
    recordAuditAfter(await auditContextFrom(access), {
      action: "menu.category.create",
      target: { id: category.id, label: category.name },
      changes: { name: { from: null, to: category.name }, display_order: { from: null, to: category.display_order } },
    });

    revalidatePath("/owner-dashboard/menu-setup");
    try {
      invalidateMenuCache(businessId);
      notifyAnalyticsUpdate(businessId);
    } catch (error) {
      console.error("Cache revalidation failed:", error);
    }
    return { success: true, category };
  } catch (error) {
    console.error("Error creating menu category:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to create category",
    };
  }
}

// Get all categories for current user's business
export async function getMenuCategories(): Promise<{
  success: boolean;
  categories?: MenuCategory[];
  error?: string;
}> {
  try {
    const access = await requirePermission("menu:view");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const getCachedCategories = unstable_cache(
      async () => {
        const supabase = supabaseAdmin;
        const { data: categories, error } = await supabase
          .from("menu_categories")
          .select("*")
          .eq("business_id", businessId)
          .order("display_order", { ascending: true });

        if (error) throw error;
        return { success: true, categories: categories || [] };
      },
      [`menu-categories-${businessId}`],
      { revalidate: 300, tags: [`menu-${businessId}`] },
    );

    return await getCachedCategories();
  } catch (error) {
    console.error("Error fetching menu categories:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to fetch categories",
    };
  }
}

// Update menu category
export async function updateMenuCategory(
  categoryId: string,
  data: UpdateMenuCategoryDTO,
): Promise<{
  success: boolean;
  category?: MenuCategory;
  error?: string;
}> {
  try {
    if (data.kind !== undefined && !isMenuCategoryKind(data.kind)) {
      return { success: false, error: "Invalid category kind" };
    }

    const supabase = await createSupabaseServerClient();

    const access = await requirePermission("menu:edit");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const before = await loadCategory(categoryId, businessId);
    if (!before) {
      return { success: false, error: "Category not found" };
    }

    const { data: category, error } = await supabase
      .from("menu_categories")
      .update({
        ...data,
        updated_at: new Date().toISOString(),
      })
      .eq("id", categoryId)
      .select()
      .single();

    if (error) throw error;

    const changes = diffChanges(before, category, ["name", "display_order"]);
    if (hasChanges(changes)) {
      recordAuditAfter(await auditContextFrom(access), { action: "menu.category.update", target: { id: categoryId, label: category.name }, changes });
    }

    revalidatePath("/owner-dashboard/menu-setup");
    try {
      invalidateMenuCache(businessId);
      notifyAnalyticsUpdate(businessId);
    } catch (error) {
      console.error("Cache revalidation failed:", error);
    }
    return { success: true, category };
  } catch (error) {
    console.error("Error updating menu category:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to update category",
    };
  }
}

// Delete menu category
export async function deleteMenuCategory(categoryId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const supabase = await createSupabaseServerClient();

    const access = await requirePermission("menu:edit");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const before = await loadCategory(categoryId, businessId);
    if (!before) {
      return { success: false, error: "Category not found" };
    }

    // Get all menu items in this category to delete their images
    const { data: items } = await supabase
      .from("menu_items")
      .select("image_url")
      .eq("category_id", categoryId);

    // Delete the category (this will cascade delete items due to foreign key)
    const { error } = await supabase
      .from("menu_categories")
      .delete()
      .eq("id", categoryId);

    if (error) throw error;

    recordAuditAfter(await auditContextFrom(access), {
      action: "menu.category.delete",
      target: { id: categoryId, label: before.name },
      detail: { items: items?.length ?? 0 },
    });

    // Delete images from storage after successful DB deletion
    if (items && items.length > 0) {
      for (const item of items) {
        if (item.image_url) {
          const filePath = extractFilePathFromUrl(item.image_url);
          if (filePath) {
            await deleteFileFromSupabase("menu-items", filePath);
          }
        }
      }
    }

    revalidatePath("/owner-dashboard/menu-setup");
    try {
      invalidateMenuCache(businessId);
      notifyAnalyticsUpdate(businessId);
    } catch (error) {
      console.error("Cache revalidation failed:", error);
    }
    return { success: true };
  } catch (error) {
    console.error("Error deleting menu category:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to delete category",
    };
  }
}


// Every size price must be a real number from 0 up to the menu's limit. The forms check this first; this is
// the server's own check, so a bad value can never reach an order total whatever called it.
function badSizePrice(sizes: Array<{ price: number }> | undefined): string | null {
  if (!sizes) return null;
  return sizes.every((size) => isValidPrice(size.price))
    ? null
    : `Every price must be a number from 0 to ${MAX_PRICE.toLocaleString("en-IN")}.`;
}
const TEMPORARY_PHOTO = "The photo did not upload. Choose it again.";

// Create menu item with sizes
export async function createMenuItem(data: CreateMenuItemDTO): Promise<{
  success: boolean;
  item?: MenuItem & { sizes: MenuItemSize[] };
  error?: string;
}> {
  try {
    const supabase = await createSupabaseServerClient();

    const access = await requirePermission("menu:edit");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const category = await loadCategory(data.category_id, businessId);
    if (!category) {
      return { success: false, error: "Category not found" };
    }

    const priceProblem = badSizePrice(data.sizes);
    if (priceProblem) return { success: false, error: priceProblem };
    if (isTemporaryImageUrl(data.image_url)) return { success: false, error: TEMPORARY_PHOTO };

    // A new dish goes after the others in its category on the guest menu (which follows display_order),
    // not tied with them at 0: it takes the next order up unless one is given.
    let displayOrder = data.display_order;
    if (displayOrder === undefined) {
      const { data: last } = await supabase
        .from("menu_items")
        .select("display_order")
        .eq("category_id", data.category_id)
        .order("display_order", { ascending: false })
        .limit(1)
        .maybeSingle();
      displayOrder = (last?.display_order ?? -1) + 1;
    }

    // First create the menu item
    const { data: item, error: itemError } = await supabase
      .from("menu_items")
      .insert({
        category_id: data.category_id,
        name: data.name,
        description: data.description,
        image_url: data.image_url || "/default-food-img.png", // Use provided image or default
        is_vegetarian:
          data.is_vegetarian !== undefined ? data.is_vegetarian : null, // Handle null for "no preference"
        display_order: displayOrder,
        template_item_id: data.template_item_id,
        is_custom: data.is_custom || false,
        has_multiple_sizes: data.has_multiple_sizes,
      })
      .select()
      .single();

    if (itemError) throw itemError;

    let sizes: MenuItemSize[] = [];

    // Then create the sizes
    if (data.sizes && data.sizes.length > 0) {
      const sizesData = data.sizes.map((size, index) => ({
        item_id: item.id,
        size_name: size.size_name,
        price: size.price,
        display_order: size.display_order || index,
      }));

      const { data: createdSizes, error: sizesError } = await supabase
        .from("menu_item_sizes")
        .insert(sizesData)
        .select();

      if (sizesError) throw sizesError;
      sizes = createdSizes || [];
    }

    // Return the complete item with sizes
    const completeItem = {
      ...item,
      sizes: sizes.sort((a, b) => a.display_order - b.display_order),
    };

    recordAuditAfter(await auditContextFrom(access), {
      action: "menu.item.create",
      target: { id: item.id, label: item.name },
      changes: { name: { from: null, to: item.name }, category: { from: null, to: category.name }, sizes: { from: null, to: sizeSummary(completeItem.sizes) } },
    });

    revalidatePath("/owner-dashboard/menu-setup");
    try {
      invalidateMenuCache(businessId);
      notifyAnalyticsUpdate(businessId);
    } catch (error) {
      console.error("Cache revalidation failed:", error);
    }
    return { success: true, item: completeItem };
  } catch (error) {
    console.error("Error creating menu item:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to create menu item",
    };
  }
}

// Get menu items for a category
export async function getMenuItems(categoryId: string): Promise<{
  success: boolean;
  items?: MenuItem[];
  error?: string;
}> {
  try {
    const supabase = await createSupabaseServerClient();

    const access = await requirePermission("menu:view");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    if (!(await ownsCategory(categoryId, businessId))) {
      return { success: false, error: "Category not found" };
    }

    const { data: items, error } = await supabase
      .from("menu_items")
      .select("*")
      .eq("category_id", categoryId)
      .order("display_order", { ascending: true });

    if (error) throw error;

    return { success: true, items: items || [] };
  } catch (error) {
    console.error("Error fetching menu items:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to fetch menu items",
    };
  }
}

// Update menu item
export async function updateMenuItem(
  itemId: string,
  data: UpdateMenuItemDTO,
): Promise<{
  success: boolean;
  item?: MenuItem & { sizes: MenuItemSize[] };
  error?: string;
}> {
  try {
    const supabase = await createSupabaseServerClient();

    const access = await requirePermission("menu:edit");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const before = await loadItem(itemId, businessId);
    if (!before) {
      return { success: false, error: "Item not found" };
    }

    const priceProblem = badSizePrice(data.sizes);
    if (priceProblem) return { success: false, error: priceProblem };
    if (isTemporaryImageUrl(data.image_url)) return { success: false, error: TEMPORARY_PHOTO };

    const sizesBefore = data.sizes ? await sizesOf(itemId) : null;

    // If updating with a new image, delete the old one first
    if (data.image_url) {
      const { data: existingItem } = await supabase
        .from("menu_items")
        .select("image_url")
        .eq("id", itemId)
        .single();

      if (
        existingItem?.image_url &&
        existingItem.image_url !== data.image_url
      ) {
        const oldFilePath = extractFilePathFromUrl(existingItem.image_url);
        if (oldFilePath) {
          await deleteFileFromSupabase("menu-items", oldFilePath);
        }
      }
    }

    // Update the menu item
    const { data: item, error: itemError } = await supabase
      .from("menu_items")
      .update({
        name: data.name,
        description: data.description,
        image_url: data.image_url,
        is_available: data.is_available,
        is_hidden: data.is_hidden,
        is_vegetarian: data.is_vegetarian,
        display_order: data.display_order,
        has_multiple_sizes: data.has_multiple_sizes,
        updated_at: new Date().toISOString(),
      })
      .eq("id", itemId)
      .select()
      .single();

    if (itemError) throw itemError;

    let sizes: MenuItemSize[] = [];

    // If sizes are provided, update them
    if (data.sizes) {
      // First, delete existing sizes
      const { error: deleteError } = await supabase
        .from("menu_item_sizes")
        .delete()
        .eq("item_id", itemId);

      if (deleteError) throw deleteError;

      // Then insert new sizes
      if (data.sizes.length > 0) {
        const sizesData = data.sizes.map((size, index) => ({
          item_id: itemId,
          size_name: size.size_name,
          price: size.price,
          display_order: size.display_order || index,
        }));

        const { data: createdSizes, error: sizesError } = await supabase
          .from("menu_item_sizes")
          .insert(sizesData)
          .select();

        if (sizesError) throw sizesError;
        sizes = createdSizes || [];
      }
    } else {
      // If no sizes provided, fetch existing sizes
      const { data: existingSizes, error: sizesError } = await supabase
        .from("menu_item_sizes")
        .select("*")
        .eq("item_id", itemId)
        .order("display_order", { ascending: true });

      if (sizesError) throw sizesError;
      sizes = existingSizes || [];
    }

    // Return the complete item with sizes
    const completeItem = {
      ...item,
      sizes: sizes.sort((a, b) => a.display_order - b.display_order),
    };

    const changes: Record<string, unknown> = diffChanges(
      { name: before.name, hidden: !!before.is_hidden, available: before.is_available !== false },
      { name: item.name, hidden: !!item.is_hidden, available: item.is_available !== false },
      ["name", "hidden", "available"],
    );
    if (sizesBefore) {
      const from = sizeSummary(sizesBefore);
      const to = sizeSummary(completeItem.sizes);
      if (from !== to) changes.sizes = { from, to };
    }
    // The picture itself is never recorded, only that it changed.
    if ((before.image_url ?? null) !== (item.image_url ?? null)) changes.image = { changed: true };
    if (hasChanges(changes)) {
      recordAuditAfter(await auditContextFrom(access), { action: "menu.item.update", target: { id: itemId, label: item.name }, changes });
    }

    revalidatePath("/owner-dashboard/menu-setup");
    try {
      invalidateMenuCache(businessId);
      notifyAnalyticsUpdate(businessId);
    } catch (error) {
      console.error("Cache revalidation failed:", error);
    }

    return { success: true, item: completeItem };
  } catch (error) {
    console.error("Error updating menu item:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to update menu item",
    };
  }
}

// Delete menu item
export async function deleteMenuItem(itemId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const supabase = await createSupabaseServerClient();

    const access = await requirePermission("menu:edit");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const existing = await loadItem(itemId, businessId);
    if (!existing) {
      return { success: false, error: "Item not found" };
    }

    // Get the item's image URL before deleting
    const { data: item } = await supabase
      .from("menu_items")
      .select("image_url")
      .eq("id", itemId)
      .single();

    // Delete the menu item from database
    const { error } = await supabase
      .from("menu_items")
      .delete()
      .eq("id", itemId);

    if (error) throw error;

    recordAuditAfter(await auditContextFrom(access), { action: "menu.item.delete", target: { id: itemId, label: existing.name } });

    // Delete image from storage after successful DB deletion
    if (item?.image_url) {
      const filePath = extractFilePathFromUrl(item.image_url);
      if (filePath) {
        await deleteFileFromSupabase("menu-items", filePath);
      }
    }

    revalidatePath("/owner-dashboard/menu-setup");
    try {
      invalidateMenuCache(businessId);
      notifyAnalyticsUpdate(businessId);
    } catch (error) {
      console.error("Cache revalidation failed:", error);
    }
    return { success: true };
  } catch (error) {
    console.error("Error deleting menu item:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to delete menu item",
    };
  }
}

// Complete menu setup - bulk save categories and items from template
export async function completeMenuSetup(setupData: MenuSetupData): Promise<{
  success: boolean;
  error?: string;
  message?: string;
}> {
  try {
    const access = await requirePermission("menu:edit");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const supabase = await createSupabaseServerClient();

    if (setupData.categories.some((c) => c.items.some((i) => isTemporaryImageUrl(i.image_url)))) {
      return { success: false, error: TEMPORARY_PHOTO };
    }

    // Start a transaction by creating all categories first
    const categoryPromises = setupData.categories.map(
      async (categoryData, index) => {
        const { data: category, error: categoryError } = await supabase
          .from("menu_categories")
          .insert({
            business_id: businessId,
            name: categoryData.name,
            description: categoryData.description,
            display_order: index,
            template_id: categoryData.template_id,
            kind: defaultCategoryKind(categoryData.template_id),
          })
          .select()
          .single();

        if (categoryError) throw categoryError;

        // Create items for this category
        const itemPromises = categoryData.items.map(
          async (itemData, itemIndex) => {
            const { data: item, error: itemError } = await supabase
              .from("menu_items")
              .insert({
                category_id: category.id,
                name: itemData.name,
                description: itemData.description,
                image_url: itemData.image_url,
                is_vegetarian:
                  itemData.is_vegetarian !== undefined
                    ? itemData.is_vegetarian
                    : null, // Handle null for "no preference"
                display_order: itemIndex,
                template_item_id: itemData.template_item_id,
                is_custom: itemData.is_custom || false,
                has_multiple_sizes: false, // Template items are single price
              })
              .select()
              .single();

            if (itemError) throw itemError;

            // Create a single size entry for template items
            const { error: sizeError } = await supabase
              .from("menu_item_sizes")
              .insert({
                item_id: item.id,
                size_name: "Regular",
                price: parseFloat(itemData.price),
                display_order: 0,
              });

            if (sizeError) throw sizeError;
          },
        );

        await Promise.all(itemPromises);
        return category;
      },
    );

    const categories = await Promise.all(categoryPromises);

    // Update or create menu setup status
    const totalItems = setupData.categories.reduce(
      (sum, cat) => sum + cat.items.length,
      0,
    );

    const { error: setupStatusError } = await supabase
      .from("menu_setup_status")
      .upsert({
        business_id: businessId,
        is_setup_complete: true,
        setup_completed_at: new Date().toISOString(),
        total_categories: categories.length,
        total_items: totalItems,
      });

    if (setupStatusError) throw setupStatusError;

    recordAuditAfter(await auditContextFrom(access), { action: "menu.setup.complete", detail: { items: totalItems } });

    revalidatePath("/owner-dashboard/menu-setup");
    try {
      invalidateMenuCache(businessId);
      notifyAnalyticsUpdate(businessId);
    } catch (error) {
      console.error("Cache revalidation failed:", error);
    }
    return {
      success: true,
      message: `Menu setup completed successfully with ${categories.length} categories and ${totalItems} items!`,
    };
  } catch (error) {
    console.error("Error completing menu setup:", error);
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to complete menu setup",
    };
  }
}

export async function getCompleteMenu(): Promise<{
  success: boolean;
  categories?: Array<
    MenuCategory & { items: (MenuItem & { sizes: MenuItemSize[] })[] }
  >;
  error?: string;
}> {
  try {
    const access = await requirePermission("menu:view");
    if (!access.ok) return { success: false, error: access.error };
    const businessId = access.businessId;

    const getCachedMenu = unstable_cache(
        async () => {
          const supabase = supabaseAdmin;

        const { data: categories, error: categoriesError } = await supabase
          .from("menu_categories")
          .select(
            `
            *,
            menu_items (
              *,
              menu_item_sizes (*)
            )
          `,
          )
          .eq("business_id", businessId)
          .eq("is_active", true)
          .order("display_order", { ascending: true });

        if (categoriesError) throw categoriesError;

        // Transform the data to include properly sorted items and sizes
        const categoriesWithSortedItems =
          categories?.map((category) => ({
            ...category,
            items: (category.menu_items || [])
              .sort((a: MenuItem, b: MenuItem) => a.display_order - b.display_order)
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              .map((item: any) => ({
                ...item,
                sizes: (item.menu_item_sizes || []).sort(
                  (a: MenuItemSize, b: MenuItemSize) =>
                    a.display_order - b.display_order,
                ),
              })),
          })) || [];

        // The management lists are alphabetical (categories, and the items in each). The customer menu does not
        // use this query and keeps the owner's display_order.
        return { success: true, categories: sortMenuByName(categoriesWithSortedItems) };
      },
      [`complete-menu-${businessId}`],
      { tags: [`menu-${businessId}`], revalidate: 900 }
    );

    return await getCachedMenu();
  } catch (error) {
    console.error("Error fetching complete menu:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to fetch menu",
    };
  }
}

export async function getMenuSetupBootstrap(): Promise<{
  success: boolean;
  isSetupComplete: boolean;
  setupStatus?: MenuSetupStatus;
  categories?: Array<
    MenuCategory & { items: (MenuItem & { sizes: MenuItemSize[] })[] }
  >;
  error?: string;
}> {
  try {
    const setupStatusResult = await checkMenuSetupStatus();
    if (!setupStatusResult.success) {
      return {
        success: false,
        isSetupComplete: false,
        error: setupStatusResult.error || "Failed to load menu setup status",
      };
    }

    if (!setupStatusResult.isSetupComplete) {
      return {
        success: true,
        isSetupComplete: false,
        setupStatus: setupStatusResult.setupStatus,
        categories: [],
      };
    }

    const menuResult = await getCompleteMenu();
    if (!menuResult.success) {
      return {
        success: false,
        isSetupComplete: true,
        setupStatus: setupStatusResult.setupStatus,
        error: menuResult.error || "Failed to load menu data",
      };
    }

    return {
      success: true,
      isSetupComplete: true,
      setupStatus: setupStatusResult.setupStatus,
      categories: menuResult.categories || [],
    };
  } catch (error) {
    console.error("Error loading menu setup bootstrap:", error);
    return {
      success: false,
      isSetupComplete: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to load menu setup bootstrap",
    };
  }
}
