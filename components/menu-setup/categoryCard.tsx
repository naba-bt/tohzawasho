// Complete CategoryCard implementation with Menu Item editing
// Replace the entire CategoryCard component in components/menu-setup/categoryCard.tsx

"use client";

import React, { useState } from "react";
import {
  MoreVertical,
  Edit,
  ChevronDown,
  ChevronUp,
  Plus,
  Trash2,
  X,
  Upload,
  Loader2,
  Eye,
  EyeOff,
} from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "../ui/shadcn-button";
import { CategoryKindIcon } from "./CategoryKindIcon";
import { Input } from "../ui/input";
import { Card, CardContent, CardHeader } from "../ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import Image from "next/image";
import {
  updateMenuCategory,
  createMenuItem,
  deleteMenuItem,
  createMenuCategory,
  uploadMenuItemImage,
  updateMenuItem,
} from "@/lib/actions/menu/actions";
import { uploadImageWithCompression } from "@/lib/utils/upload-with-compression";
import type { MenuCategoryKind } from "@/lib/types/menu-management";
import { formatPriceRange, formatSizePrice } from "@/lib/utils/menu-price";
import { parsePriceInput } from "@/lib/utils/price-input";
import { DEFAULT_MENU_IMAGE, normalizeMenuImageUrl, photoToSave } from "@/lib/utils/image-url";
import { setItemAvailability, setItemHidden, type DatabaseMenuItem } from "./availability";
import { AvailabilityButton } from "./MenuQuickAccess";

const CATEGORY_KIND_OPTIONS: Array<{ value: MenuCategoryKind; label: string }> =
  [
    { value: "food", label: "Food" },
    { value: "drink", label: "Drinks" },
  ];

interface CategoryCardProps {
  id: string;
  title: string;
  /** Which side of the customer menu's Food / Drinks switch the category sits on. */
  kind?: MenuCategoryKind;
  isOpen: boolean;
  isEditing?: boolean;
  existingItems?: DatabaseMenuItem[];
  onOpenChange: (isOpen: boolean) => void;
  onDelete?: (id: string) => void;
  onSave?: (id: string, newTitle: string, kind: MenuCategoryKind) => void;
  // New callback for category creation
  onCategoryCreate?: (
    tempId: string,
    newCategory: { id: string; name: string; kind: MenuCategoryKind },
  ) => void;
  // New callbacks for menu item operations
  onMenuItemAdd?: (categoryId: string, newItem: DatabaseMenuItem) => void;
  onMenuItemUpdate?: (
    categoryId: string,
    updatedItem: DatabaseMenuItem,
  ) => void;
  onMenuItemDelete?: (categoryId: string, itemId: string) => void;
}

// Enhanced Menu Item Form Component (handles both add and edit)
interface MenuItemFormProps {
  isOpen: boolean;
  onToggle: (isOpen: boolean) => void;
  onDelete: () => void;
  onSave: (itemData: {
    name: string;
    description: string;
    is_vegetarian: boolean | null;
    has_multiple_sizes: boolean;
    sizes: Array<{ size_name: string; price: number }>;
    image_url: string;
  }) => void;
  editItem?: DatabaseMenuItem; // Optional - if provided, this is edit mode
  isLoading?: boolean; // Loading state for save operation
}

function MenuItemForm({
  isOpen,
  onToggle,
  onDelete,
  onSave,
  editItem,
  isLoading = false,
}: MenuItemFormProps) {
  const isEditMode = !!editItem;
  const formRef = React.useRef<HTMLDivElement>(null);
  const uid = React.useId();
  const [errors, setErrors] = useState<{
    name?: string;
    price?: string;
    sizes?: string;
  }>({});

  // Initialize form with existing data if editing
  const [name, setName] = useState(editItem?.name || "");
  const [description, setDescription] = useState(editItem?.description || "");
  const [isVegetarian, setIsVegetarian] = useState<boolean | null>(
    editItem?.is_vegetarian !== undefined ? editItem.is_vegetarian : null,
  );
  const [hasMultipleSizes, setHasMultipleSizes] = useState(
    editItem?.has_multiple_sizes || false,
  );
  const [singlePrice, setSinglePrice] = useState(
    editItem && !editItem.has_multiple_sizes
      ? editItem.sizes?.[0]?.price.toString() || ""
      : "",
  );
  const [sizes, setSizes] = useState<
    Array<{ size_name: string; price: string }>
  >(
    editItem?.has_multiple_sizes && editItem.sizes
      ? editItem.sizes.map((s) => ({
          size_name: s.size_name,
          price: s.price.toString(),
        }))
      : [{ size_name: "", price: "" }],
  );
  const [isSaving, setIsSaving] = useState(false);

  // Image handling
  const [selectedImageFile, setSelectedImageFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string>(
    normalizeMenuImageUrl(editItem?.image_url),
  );
  const [isUploadingImage, setIsUploadingImage] = useState(false);

  // Scroll to form when it opens
  React.useEffect(() => {
    if (isOpen && formRef.current) {
      setTimeout(() => {
        formRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      }, 100);
    }
  }, [isOpen]);

  // Reset form when editItem changes
  React.useEffect(() => {
    if (editItem) {
      setName(editItem.name);
      setDescription(editItem.description || "");
      setIsVegetarian(
        editItem.is_vegetarian !== undefined ? editItem.is_vegetarian : null,
      );
      setHasMultipleSizes(editItem.has_multiple_sizes);
      setSinglePrice(
        !editItem.has_multiple_sizes
          ? editItem.sizes?.[0]?.price.toString() || ""
          : "",
      );
      setSizes(
        editItem.has_multiple_sizes && editItem.sizes
          ? editItem.sizes.map((s) => ({
              size_name: s.size_name,
              price: s.price.toString(),
            }))
          : [{ size_name: "", price: "" }],
      );
      setImagePreviewUrl(normalizeMenuImageUrl(editItem.image_url));
    }
  }, [editItem]);

  React.useEffect(() => {
    if (selectedImageFile) {
      const objectUrl = URL.createObjectURL(selectedImageFile);
      setImagePreviewUrl(objectUrl);
      return () => URL.revokeObjectURL(objectUrl);
    }
  }, [selectedImageFile]);

  const addSize = () => {
    setSizes([...sizes, { size_name: "", price: "" }]);
  };

  const removeSize = (index: number) => {
    setSizes(sizes.filter((_, i) => i !== index));
  };

  const updateSize = (
    index: number,
    field: "size_name" | "price",
    value: string,
  ) => {
    setSizes(
      sizes.map((size, i) =>
        i === index ? { ...size, [field]: value } : size,
      ),
    );
  };

  const handleImageSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      setSelectedImageFile(file);
    }
  };

  // Each problem is shown beside its field; focus moves to the first one.
  const validateForm = () => {
    const next: typeof errors = {};

    if (!name.trim()) next.name = "Enter the dish name.";

    if (hasMultipleSizes) {
      // A half-filled option is reported by its number, never dropped quietly; a fully empty one is ignored.
      let complete = 0;
      for (let i = 0; i < sizes.length && !next.sizes; i++) {
        const label = sizes[i].size_name.trim();
        const cost = sizes[i].price.trim();
        if (!label && !cost) continue;
        if (!label) next.sizes = `Option ${i + 1} needs a name.`;
        else if (!cost) next.sizes = `Option ${i + 1} (${label}) needs a price.`;
        else if (parsePriceInput(cost) === null) {
          next.sizes = `Option ${i + 1} (${label}): enter the price as a plain number, for example 150. No letters, no minus sign.`;
        } else complete += 1;
      }
      if (!next.sizes && complete === 0) {
        next.sizes = "Add at least one option with a name and a price.";
      }
    } else if (parsePriceInput(singlePrice) === null) {
      next.price = "Enter the price as a plain number, for example 150 or 1,200. No letters, no minus sign.";
    }

    setErrors(next);
    const firstInvalid = next.name
      ? `${uid}-name`
      : next.price
        ? `${uid}-price`
        : next.sizes
          ? `${uid}-size-0`
          : null;
    if (firstInvalid) document.getElementById(firstInvalid)?.focus();
    return !firstInvalid;
  };

  const handleSave = async () => {
    if (!validateForm()) return;

    setIsSaving(true);

    try {
      let uploadedUrl: string | undefined;

      // Upload new image if selected
      if (selectedImageFile) {
        setIsUploadingImage(true);
        const uploadResult = await uploadImageWithCompression(
          selectedImageFile,
          uploadMenuItemImage,
        );
        if (uploadResult.success && uploadResult.url) {
          uploadedUrl = uploadResult.url;
        } else {
          console.error("Image upload failed:", uploadResult.error);
          // A dish on the standard picture (or with a saved blob: address) has no photo to keep.
          toast.error(
            photoToSave(editItem?.image_url) !== DEFAULT_MENU_IMAGE
              ? "The photo did not upload. The dish is saved with its current photo."
              : "The photo did not upload. The dish is saved without a photo.",
          );
        }
        setIsUploadingImage(false);
      }

      // Prepare sizes data
      const sizesData = hasMultipleSizes
        ? sizes
            .filter((size) => size.size_name.trim() && size.price.trim())
            .map((size) => ({
              size_name: size.size_name.trim(),
              price: parsePriceInput(size.price) as number,
            }))
        : [
            {
              size_name: "Regular",
              price: parsePriceInput(singlePrice) as number,
            },
          ];

      const itemData = {
        name: name.trim(),
        description: description.trim(),
        is_vegetarian: isVegetarian,
        has_multiple_sizes: hasMultipleSizes,
        sizes: sizesData,
        image_url: photoToSave(editItem?.image_url, uploadedUrl),
      };

      onSave(itemData);
    } catch (error) {
      console.error("Error saving item:", error);
      toast.error("Could not save the dish. Try again.");
    } finally {
      setIsSaving(false);
      setIsUploadingImage(false);
    }
  };

  if (!isOpen) return null;

  return (
    <Card ref={formRef} className="scroll-mt-24 border-2 border-primary/50 bg-background">
      <CardContent className="p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h4 className="font-medium">
            {isEditMode ? "Edit dish" : "Add dish"}
          </h4>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => onToggle(false)}
            aria-label={isEditMode ? "Close edit form" : "Close add dish form"}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Item Name */}
        <div>
          <label htmlFor={`${uid}-name`} className="text-sm font-medium">
            Dish name
          </label>
          <Input
            id={`${uid}-name`}
            placeholder="Enter dish name"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
            }}
            disabled={isLoading || isSaving || isUploadingImage}
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? `${uid}-name-error` : undefined}
            className={errors.name ? "border-destructive" : undefined}
          />
          {errors.name && (
            <p id={`${uid}-name-error`} role="alert" className="mt-1 text-sm text-destructive">
              {errors.name}
            </p>
          )}
        </div>

        {/* Description */}
        <div>
          <label htmlFor={`${uid}-description`} className="text-sm font-medium">
            Description
          </label>
          <Textarea
            id={`${uid}-description`}
            placeholder="Enter item description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={isLoading || isSaving || isUploadingImage}
            rows={2}
          />
        </div>

        {/* Image Upload */}
        <div>
          <span className="text-sm font-medium">Photo</span>
          <div className="flex items-center gap-4 mt-2">
            <div className="relative w-20 h-20 rounded-md border overflow-hidden">
              <Image
                src={imagePreviewUrl}
                alt="Item preview"
                fill
                sizes="80px"
                unoptimized
                className="object-cover"
              />
            </div>
            <div className="flex-1">
              <input
                type="file"
                accept="image/*"
                onChange={handleImageSelect}
                className="hidden"
                id={`${uid}-image`}
              />
              <label htmlFor={`${uid}-image`}>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2 cursor-pointer"
                  asChild
                >
                  <span>
                    <Upload className="h-4 w-4" />
                    {selectedImageFile ? "Change photo" : "Upload photo"}
                  </span>
                </Button>
              </label>
              <p className="text-xs text-muted-foreground mt-1">
                A photo of this dish
              </p>
            </div>
          </div>
        </div>

        {/* Vegetarian Option */}
        <div>
          <label htmlFor={`${uid}-diet`} className="text-sm font-medium">
            Dietary preference
          </label>
          <Select
            value={
              isVegetarian === null ? "none" : isVegetarian ? "veg" : "non-veg"
            }
            onValueChange={(value) => {
              if (value === "none") setIsVegetarian(null);
              else if (value === "veg") setIsVegetarian(true);
              else setIsVegetarian(false);
            }}
            disabled={isLoading || isSaving || isUploadingImage}
          >
            <SelectTrigger id={`${uid}-diet`} className="cursor-pointer">
              <SelectValue placeholder="Select dietary preference" />
            </SelectTrigger>
            <SelectContent className="bg-white">
              <SelectItem value="none" className="cursor-pointer">
                No preference
              </SelectItem>
              <SelectItem value="veg" className="cursor-pointer">
                Vegetarian
              </SelectItem>
              <SelectItem value="non-veg" className="cursor-pointer">
                Non-Vegetarian
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Pricing Type */}
        <div>
          <span id={`${uid}-pricing`} className="text-sm font-medium">
            Pricing
          </span>
          <div role="group" aria-labelledby={`${uid}-pricing`} className="flex gap-4 mt-2">
            <Button
              variant={!hasMultipleSizes ? "default" : "outline"}
              aria-pressed={!hasMultipleSizes}
              size="sm"
              onClick={() => setHasMultipleSizes(false)}
              disabled={isLoading || isSaving || isUploadingImage}
            >
              Single Price
            </Button>
            <Button
              variant={hasMultipleSizes ? "default" : "outline"}
              aria-pressed={hasMultipleSizes}
              size="sm"
              onClick={() => setHasMultipleSizes(true)}
              disabled={isLoading || isSaving || isUploadingImage}
            >
              Options
            </Button>
          </div>
        </div>

        {/* Pricing Input */}
        {hasMultipleSizes ? (
          <div className="space-y-3">
            <span id={`${uid}-sizes`} className="block text-sm font-medium">
              Options and prices
            </span>
            {sizes.map((size, index) => (
              <div key={index} className="flex gap-2">
                <Input
                  id={`${uid}-size-${index}`}
                  aria-label={`Option ${index + 1} name`}
                  placeholder="Option name (e.g., Small, Half, Large)"
                  value={size.size_name}
                  onChange={(e) =>
                    updateSize(index, "size_name", e.target.value)
                  }
                  className="flex-1"
                  disabled={isLoading || isSaving || isUploadingImage}
                />
                <Input
                  aria-label={`Option ${index + 1} price in Nu.`}
                  placeholder="Price"
                  type="number"
                  inputMode="decimal"
                  value={size.price}
                  onChange={(e) => updateSize(index, "price", e.target.value)}
                  className="w-24"
                  disabled={isLoading || isSaving || isUploadingImage}
                />
                {sizes.length > 1 && (
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => removeSize(index)}
                    disabled={isLoading || isSaving || isUploadingImage}
                    aria-label={`Remove option ${index + 1}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              onClick={addSize}
              disabled={isLoading || isSaving || isUploadingImage}
            >
              <Plus className="h-4 w-4 mr-2" />
              Add option
            </Button>
            {errors.sizes && (
              <p role="alert" className="text-sm text-destructive">
                {errors.sizes}
              </p>
            )}
          </div>
        ) : (
          <div>
            <label htmlFor={`${uid}-price`} className="text-sm font-medium">
              Price (Nu.)
            </label>
            <Input
              id={`${uid}-price`}
              placeholder="Enter price"
              type="number"
              inputMode="decimal"
              value={singlePrice}
              onChange={(e) => {
                setSinglePrice(e.target.value);
                if (errors.price) setErrors((prev) => ({ ...prev, price: undefined }));
              }}
              disabled={isLoading || isSaving || isUploadingImage}
              aria-invalid={!!errors.price}
              aria-describedby={errors.price ? `${uid}-price-error` : undefined}
              className={errors.price ? "border-destructive" : undefined}
            />
            {errors.price && (
              <p id={`${uid}-price-error`} role="alert" className="mt-1 text-sm text-destructive">
                {errors.price}
              </p>
            )}
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex justify-end gap-2 pt-4 border-t">
          <Button
            variant="outline"
            onClick={onDelete}
            disabled={isLoading || isSaving || isUploadingImage}
          >
            Cancel
          </Button>
          <Button
            onClick={handleSave}
            disabled={isLoading || isSaving || isUploadingImage}
          >
            {isUploadingImage
              ? "Uploading..."
              : isLoading || isSaving
                ? isEditMode
                  ? "Updating..."
                  : "Saving..."
                : isEditMode
                  ? "Save changes"
                  : "Save dish"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export default function CategoryCard({
  id,
  title,
  kind = "food",
  isOpen,
  isEditing = false,
  existingItems = [],
  onOpenChange,
  onDelete,
  onSave,
  onCategoryCreate,
  onMenuItemAdd,
  onMenuItemUpdate,
  onMenuItemDelete,
}: CategoryCardProps) {
  const [isEditingLocal, setIsEditingLocal] = useState(isEditing);
  const [editedTitle, setEditedTitle] = useState(title);
  const [editedKind, setEditedKind] = useState<MenuCategoryKind>(kind);
  const [showNewItemForm, setShowNewItemForm] = useState(false);
  const newItemRef = React.useRef<HTMLDivElement>(null);
  // Opens the new dish form, which sits at the top of the list under the pinned header, and brings its top
  // into view from wherever the owner is in a long list (the button at the bottom, say).
  const openNewItemForm = () => {
    setShowNewItemForm(true);
    window.setTimeout(() => {
      const el = newItemRef.current;
      if (!el) return;
      const PINNED_HEADER = 96;
      const top = el.getBoundingClientRect().top;
      if (top >= PINNED_HEADER && top < window.innerHeight * 0.6) return; // already well in view
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({
        top: Math.max(0, top + window.scrollY - PINNED_HEADER),
        behavior: reduced ? "auto" : "smooth",
      });
    }, 150);
  };
  const [editingItem, setEditingItem] = useState<DatabaseMenuItem | null>(null);

  // Loading states for menu item operations
  const [isCreatingItem, setIsCreatingItem] = useState(false);
  const [isUpdatingItem, setIsUpdatingItem] = useState(false);
  const [isDeletingItem, setIsDeletingItem] = useState<string | null>(null);
  const [pendingDeleteItemId, setPendingDeleteItemId] = useState<string | null>(
    null,
  );
  const [isTogglingAvailability, setIsTogglingAvailability] = useState<
    string | null
  >(null);

  // Loading state for category creation
  const [isCreatingCategory, setIsCreatingCategory] = useState(false);

  const isNewCategory = !title;

  React.useEffect(() => {
    if (isEditing || isNewCategory) {
      setIsEditingLocal(true);
    }
  }, [isEditing, isNewCategory]);

  const handleSaveNewItem = async (itemData: {
    name: string;
    description: string;
    is_vegetarian: boolean | null;
    has_multiple_sizes: boolean;
    sizes: Array<{ size_name: string; price: number }>;
    image_url: string;
  }) => {
    try {
      setIsCreatingItem(true);

      const result = await createMenuItem({
        category_id: id,
        name: itemData.name,
        description: itemData.description,
        image_url: itemData.image_url,
        is_vegetarian: itemData.is_vegetarian,
        is_custom: true,
        has_multiple_sizes: itemData.has_multiple_sizes,
        sizes: itemData.sizes,
      });

      if (result.success && result.item) {
        setShowNewItemForm(false);

        // Use callback to update parent state instead of page refresh
        if (onMenuItemAdd) {
          onMenuItemAdd(id, result.item);
        }
        toast.success(`${result.item.name} added`);
      } else {
        console.error("❌ Failed to save menu item:", result.error);
        toast.error(result.error ? `Could not save the dish: ${result.error}` : "Could not save the dish.");
      }
    } catch (error) {
      console.error("❌ Error saving menu item:", error);
      toast.error("Could not save the dish. Try again.");
    } finally {
      setIsCreatingItem(false);
    }
  };

  const handleSaveEditItem = async (itemData: {
    name: string;
    description: string;
    is_vegetarian: boolean | null;
    has_multiple_sizes: boolean;
    sizes: Array<{ size_name: string; price: number }>;
    image_url: string;
  }) => {
    if (!editingItem) return;

    try {
      setIsUpdatingItem(true);

      const result = await updateMenuItem(editingItem.id, {
        name: itemData.name,
        description: itemData.description,
        image_url: itemData.image_url,
        is_available: editingItem.is_available, // Keep current availability
        is_vegetarian: itemData.is_vegetarian,
        has_multiple_sizes: itemData.has_multiple_sizes,
        sizes: itemData.sizes,
      });

      if (result.success && result.item) {
        setEditingItem(null);

        // Use callback to update parent state instead of page refresh
        if (onMenuItemUpdate) {
          onMenuItemUpdate(id, result.item);
        }
        toast.success(`${result.item.name} saved`);
      } else {
        console.error("❌ Failed to update menu item:", result.error);
        toast.error(result.error ? `Could not save the dish: ${result.error}` : "Could not save the dish.");
      }
    } catch (error) {
      console.error("❌ Error updating menu item:", error);
      toast.error("Could not save the dish. Try again.");
    } finally {
      setIsUpdatingItem(false);
    }
  };

  const handleToggleHidden = async (item: DatabaseMenuItem) => {
    setIsTogglingAvailability(item.id);
    const updated = await setItemHidden(item, (dish) => onMenuItemUpdate?.(id, dish));
    if (updated) onMenuItemUpdate?.(id, updated);
    setIsTogglingAvailability(null);
  };

  const handleToggleAvailability = async (item: DatabaseMenuItem) => {
    setIsTogglingAvailability(item.id);
    const updated = await setItemAvailability(item, (dish) => onMenuItemUpdate?.(id, dish));
    if (updated) onMenuItemUpdate?.(id, updated);
    setIsTogglingAvailability(null);
  };

  const handleDeleteExistingItem = (itemId: string) => {
    setPendingDeleteItemId(itemId);
  };

  const handleConfirmDeleteItem = async () => {
    if (!pendingDeleteItemId) return;
    const itemId = pendingDeleteItemId;
    setPendingDeleteItemId(null);
    try {
      setIsDeletingItem(itemId);
      const result = await deleteMenuItem(itemId);
      if (result.success) {
        if (onMenuItemDelete) {
          onMenuItemDelete(id, itemId);
        }
        toast.success("Dish deleted");
      } else {
        toast.error(result.error ? `Could not delete the dish: ${result.error}` : "Could not delete the dish.");
      }
    } catch (error) {
      console.error("Error deleting menu item:", error);
      toast.error("Could not delete the dish. Try again.");
    } finally {
      setIsDeletingItem(null);
    }
  };

  const handleSaveEdit = async () => {
    if (editedTitle.trim()) {
      const isTemporaryCategory = id.startsWith("temp-");

      if (isTemporaryCategory) {
        try {
          setIsCreatingCategory(true);
          const result = await createMenuCategory({
            name: editedTitle.trim(),
            kind: editedKind,
          });
          if (result.success && result.category) {
            setIsEditingLocal(false);

            // Use callback to update parent state instead of page refresh
            if (onCategoryCreate) {
              onCategoryCreate(id, result.category);
            }
            toast.success(`${result.category.name} created`);
          } else {
            toast.error(result.error ? `Could not create the category: ${result.error}` : "Could not create the category.");
          }
        } catch {
          toast.error("Could not create the category. Try again.");
        } finally {
          setIsCreatingCategory(false);
        }
      } else if (onSave) {
        onSave(id, editedTitle.trim(), editedKind);
        setIsEditingLocal(false);
      } else {
        try {
          const result = await updateMenuCategory(id, {
            name: editedTitle.trim(),
            kind: editedKind,
          });
          if (result.success) {
            setIsEditingLocal(false);
            window.location.reload();
          } else {
            toast.error(result.error ? `Could not save the category: ${result.error}` : "Could not save the category.");
          }
        } catch (error) {
          console.error("❌ Error updating category:", error);
          toast.error("Could not save the category. Try again.");
        }
      }
    }
  };

  const handleCancelEdit = () => {
    setEditedTitle(title);
    setEditedKind(kind);
    setIsEditingLocal(false);
    if (!title) {
      onDelete?.(id);
    }
  };

  // Only saved dishes count; the open add or edit form is a draft.
  const itemCount = existingItems.length;
  const panelId = `category-panel-${id}`;
  const displayTitle = title || "Untitled category";

  const toggleOpen = () => {
    const newOpenState = !isOpen;
    onOpenChange(newOpenState);
    // Close edit forms when collapsing the category
    if (!newOpenState) {
      setEditingItem(null);
      setShowNewItemForm(false);
    }
  };

  const formatItemPrice = (item: DatabaseMenuItem) => {
    if (!item.sizes || item.sizes.length === 0) return "No price set";
    return formatPriceRange(item.sizes.map((s) => s.price));
  };

  if (isEditingLocal) {
    return (
      <Card className="border bg-background">
        <CardContent className="p-4 space-y-4">
          <Input
            aria-label="Category name"
            placeholder="Enter category name"
            value={editedTitle}
            onChange={(e) => setEditedTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                handleSaveEdit();
              }
              if (e.key === "Escape") {
                handleCancelEdit();
              }
            }}
            autoFocus
            disabled={isCreatingCategory}
          />
          <div>
            <span
              id={`category-kind-label-${id}`}
              className="text-sm font-medium"
            >
              Shown under
            </span>
            <div
              role="radiogroup"
              aria-labelledby={`category-kind-label-${id}`}
              className="flex gap-2 mt-2"
            >
              {CATEGORY_KIND_OPTIONS.map((option) => (
                <Button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={editedKind === option.value}
                  variant={editedKind === option.value ? "default" : "outline"}
                  size="sm"
                  onClick={() => setEditedKind(option.value)}
                  disabled={isCreatingCategory}
                >
                  <CategoryKindIcon kind={option.value} label={false} className="mr-1.5 h-5 w-5 bg-transparent" />
                  {option.label}
                </Button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Customers can switch between Food and Drinks on the menu.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              className="border-primary text-primary-ink"
              size="sm"
              onClick={handleCancelEdit}
              disabled={isCreatingCategory}
            >
              Cancel
            </Button>
            <Button
              className="bg-primary-strong text-white"
              size="sm"
              onClick={handleSaveEdit}
              disabled={!editedTitle.trim() || isCreatingCategory}
            >
              {isCreatingCategory ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Creating...
                </>
              ) : (
                "Save"
              )}
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  // Adding is off while something else in this category is being edited, saved or deleted.
  const addDishDisabled =
    showNewItemForm ||
    !!editingItem ||
    isCreatingItem ||
    isUpdatingItem ||
    !!isDeletingItem ||
    !!isTogglingAvailability;

  return (
    <>
      <Card className="border bg-background shadow-sm hover:shadow-md transition-shadow">
        {/* An open category keeps its header, and the Add dish button in it, pinned while its dishes scroll. */}
        <CardHeader
          className={
            isOpen
              ? "sticky top-0 z-10 rounded-t-xl border-b bg-background p-4"
              : "p-4"
          }
        >
          <div className="flex items-center justify-between gap-2">
            {/* Food or Drinks, shown as an icon. (The old six-dot grip looked draggable; categories can't be reordered.) */}
            <CategoryKindIcon kind={kind} />
            {/* The whole title area opens and closes the category; it is one real button. */}
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={panelId}
              aria-label={`${isOpen ? "Collapse" : "Expand"} ${displayTitle}`}
              onClick={toggleOpen}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className="break-words text-base font-medium">
                    {displayTitle}
                  </span>
                </div>
                {!isOpen && existingItems.length > 0 && (
                  <p className="truncate text-sm text-muted-foreground">
                    {existingItems
                      .slice(0, 2)
                      .map((item) => item.name)
                      .join(", ")}
                    {existingItems.length > 2 &&
                      ` +${existingItems.length - 2} more`}
                  </p>
                )}
              </div>
              {itemCount > 0 && (
                <Badge variant="secondary" className="shrink-0 text-xs">
                  {itemCount} {itemCount === 1 ? "item" : "items"}
                </Badge>
              )}
            </button>

            {/* The actions sit together on the right: add a dish, more, and the open/close arrow last. */}
            <div className="flex shrink-0 items-center gap-1">
              {isOpen && (
                <Button
                  size="sm"
                  className="h-11 gap-1.5 px-3 md:h-9"
                  onClick={openNewItemForm}
                  disabled={addDishDisabled}
                  aria-label={`Add dish to ${displayTitle}`}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Add dish</span>
                </Button>
              )}
              {/* modal={false}: Delete category opens a confirm dialog from this menu; a modal menu can leave the page unclickable after Cancel. */}
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`More actions for ${displayTitle}`}
                  >
                    <MoreVertical className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuItem
                    onClick={() => {
                      setEditedTitle(title);
                      setEditedKind(kind);
                      setIsEditingLocal(true);
                    }}
                    className="min-h-11 cursor-pointer md:min-h-0"
                  >
                    <Edit className="mr-2 h-4 w-4" />
                    Edit category
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => onDelete?.(id)}
                    className="min-h-11 cursor-pointer text-red-600 hover:text-red-700 md:min-h-0"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete category
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {/* The title button already opens and closes the category for keyboards and screen readers; this arrow is the same switch for the pointer. */}
              <button
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                onClick={toggleOpen}
                className="flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {isOpen ? <ChevronUp className="h-5 w-5" /> : <ChevronDown className="h-5 w-5" />}
              </button>
            </div>
          </div>
        </CardHeader>

        {isOpen && (
          <CardContent id={panelId} className="space-y-3 px-4 pb-4 pt-4">
            {/* New Item Form: at the top, under the pinned header, so a long list never hides it. It scrolls itself into view. */}
            {showNewItemForm && (
              <div ref={newItemRef}>
                <MenuItemForm
                  isOpen={showNewItemForm}
                  onToggle={setShowNewItemForm}
                  onDelete={() => setShowNewItemForm(false)}
                  onSave={handleSaveNewItem}
                  isLoading={isCreatingItem}
                />
              </div>
            )}

            {/* Existing Items */}
            {existingItems.map((item) => (
              <React.Fragment key={item.id}>
                <Card className={`border ${item.is_hidden ? "bg-muted/40" : ""}`}>
                  <CardContent className="p-3">
                    <div className="flex flex-wrap items-center gap-3 sm:flex-nowrap">
                      {/* Item Image */}
                      <div className="relative w-12 h-12 rounded-md overflow-hidden flex-shrink-0">
                        <Image
                          src={normalizeMenuImageUrl(item.image_url)}
                          alt={item.name}
                          fill
                          sizes="48px"
                          unoptimized
                          className="object-cover"
                        />
                      </div>

                      {/* Item Details */}
                      <div className="min-w-0 flex-1 basis-40">
                        <div className="flex items-center gap-2">
                          <h4 className="text-sm font-medium truncate">
                            {item.name}
                          </h4>
                          {item.is_hidden && (
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs font-semibold text-muted-foreground">
                              Hidden
                            </span>
                          )}
                          {!item.is_available && (
                            <span className="text-xs font-semibold px-1.5 py-0.5 rounded bg-red-100 text-red-700 shrink-0">
                              Sold out
                            </span>
                          )}
                        </div>
                        {item.description && (
                          <p className="text-xs text-muted-foreground truncate">
                            {item.description}
                          </p>
                        )}
                        <div
                          className={`text-sm font-medium tabular-nums ${item.is_available ? "text-primary-ink" : "text-muted-foreground"}`}
                        >
                          {formatItemPrice(item)}
                        </div>
                        {item.has_multiple_sizes && item.sizes && (
                          <div className="text-xs text-muted-foreground">
                            {item.sizes
                              .map((s) => formatSizePrice(s.size_name, s.price))
                              .join(", ")}
                          </div>
                        )}
                      </div>

                      {/* Action Buttons */}
                      <div className="ml-auto flex flex-shrink-0 items-center gap-1">
                        {item.is_vegetarian !== null && (
                          <div
                            className="px-3 py-2"
                            role="img"
                            aria-label={
                              item.is_vegetarian
                                ? "Vegetarian"
                                : "Non-vegetarian"
                            }
                            title={
                              item.is_vegetarian
                                ? "Vegetarian"
                                : "Non-vegetarian"
                            }
                          >
                            <div
                              className={`w-4 h-4 rounded-sm border-2 flex items-center justify-center bg-white ${
                                item.is_vegetarian
                                  ? "border-green-600"
                                  : "border-red-600"
                              }`}
                            >
                              <div
                                className={`w-2 h-2 rounded-full ${
                                  item.is_vegetarian
                                    ? "bg-green-600"
                                    : "bg-red-600"
                                }`}
                              />
                            </div>
                          </div>
                        )}
                        {/* Availability toggle */}
                        <AvailabilityButton
                          item={item}
                          busy={isTogglingAvailability === item.id}
                          onToggle={() => handleToggleAvailability(item)}
                          className={isDeletingItem === item.id ? "pointer-events-none opacity-50" : undefined}
                        />
                        {/* Hide from guests, or show again. Different from sold out: a hidden dish is not on the guest menu at all. */}
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleToggleHidden(item)}
                          aria-label={item.is_hidden ? `Show ${item.name} to guests` : `Hide ${item.name} from guests`}
                          title={item.is_hidden ? "Show to guests" : "Hide from guests"}
                          disabled={
                            isDeletingItem === item.id ||
                            isTogglingAvailability === item.id
                          }
                        >
                          {item.is_hidden ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => setEditingItem(item)}
                          aria-label={`Edit ${item.name}`}
                          disabled={
                            isDeletingItem === item.id ||
                            isTogglingAvailability === item.id
                          }
                        >
                          <Edit className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleDeleteExistingItem(item.id)}
                          aria-label={`Delete ${item.name}`}
                          className="text-red-600 hover:text-red-700"
                          disabled={
                            isDeletingItem === item.id ||
                            isTogglingAvailability === item.id
                          }
                        >
                          {isDeletingItem === item.id ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Trash2 className="h-4 w-4" />
                          )}
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* Edit Item Form - shown right below the item being edited */}
                {editingItem?.id === item.id && (
                  <MenuItemForm
                    isOpen={!!editingItem}
                    onToggle={(isOpen) => !isOpen && setEditingItem(null)}
                    onDelete={() => setEditingItem(null)}
                    onSave={handleSaveEditItem}
                    editItem={editingItem}
                    isLoading={isUpdatingItem}
                  />
                )}
              </React.Fragment>
            ))}

            {/* Add dish button at the end of the list, as well as the one in the header (the empty state below has its own) */}
            {existingItems.length > 0 || showNewItemForm || editingItem ? (
            <Button
              variant="outline"
              className="h-11 w-full border-dashed border-primary text-primary-ink hover:bg-primary/5 md:h-9"
              onClick={openNewItemForm}
              disabled={addDishDisabled}
            >
              <Plus className="h-4 w-4 mr-2" />
              Add dish to {title}
            </Button>
            ) : null}

            {/* Empty State */}
            {existingItems.length === 0 && !showNewItemForm && !editingItem && (
              <div className="py-6 text-center">
                <p className="text-sm text-muted-foreground">
                  No dishes in this category yet.
                </p>
                <Button
                  className="mt-3"
                  onClick={openNewItemForm}
                >
                  <Plus className="h-4 w-4 mr-2" />
                  Add dish
                </Button>
              </div>
            )}
          </CardContent>
        )}
      </Card>
      <ConfirmDialog
        open={!!pendingDeleteItemId}
        title="Delete dish?"
        description="This dish will be permanently removed from this category."
        confirmLabel="Delete"
        destructive
        isPending={!!isDeletingItem}
        onConfirm={handleConfirmDeleteItem}
        onCancel={() => setPendingDeleteItemId(null)}
      />
    </>
  );
}
