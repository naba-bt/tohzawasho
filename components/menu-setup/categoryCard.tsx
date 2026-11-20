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
import { Button } from "../ui/shadcn-button";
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

const CATEGORY_KIND_OPTIONS: Array<{ value: MenuCategoryKind; label: string }> =
  [
    { value: "food", label: "Food" },
    { value: "drink", label: "Drinks" },
  ];

// Database menu item interface (with sizes) - matches parent component type
interface DatabaseMenuItem {
  id: string;
  name: string;
  description?: string;
  image_url?: string;
  is_available: boolean;
  is_vegetarian: boolean | null; // Fix: Allow null to match database type
  has_multiple_sizes: boolean;
  sizes?: Array<{
    id: string;
    size_name: string;
    price: number;
  }>;
}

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
    editItem?.image_url || "/default-food-img.png",
  );
  const [isUploadingImage, setIsUploadingImage] = useState(false);

  // Scroll to form when it opens
  React.useEffect(() => {
    if (isOpen && formRef.current) {
      setTimeout(() => {
        formRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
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
      setImagePreviewUrl(editItem.image_url || "/default-food-img.png");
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

  const validateForm = () => {
    if (!name.trim()) {
      alert("Please enter item name");
      return false;
    }

    if (hasMultipleSizes) {
      const validSizes = sizes.filter(
        (size) => size.size_name.trim() && size.price.trim(),
      );
      if (validSizes.length === 0) {
        alert("Please add at least one option with a name and a price");
        return false;
      }
    } else {
      if (!singlePrice.trim() || isNaN(parseFloat(singlePrice))) {
        alert("Please enter a valid price");
        return false;
      }
    }

    return true;
  };

  const handleSave = async () => {
    if (!validateForm()) return;

    setIsSaving(true);

    try {
      let finalImageUrl = imagePreviewUrl;

      // Upload new image if selected
      if (selectedImageFile) {
        setIsUploadingImage(true);
        const uploadResult = await uploadImageWithCompression(
          selectedImageFile,
          uploadMenuItemImage,
        );
        if (uploadResult.success && uploadResult.url) {
          finalImageUrl = uploadResult.url;
        } else {
          console.error("Image upload failed:", uploadResult.error);
          alert(
            "Image upload failed, but item will be saved with current image",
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
              price: parseFloat(size.price),
            }))
        : [
            {
              size_name: "Regular",
              price: parseFloat(singlePrice),
            },
          ];

      const itemData = {
        name: name.trim(),
        description: description.trim(),
        is_vegetarian: isVegetarian,
        has_multiple_sizes: hasMultipleSizes,
        sizes: sizesData,
        image_url: finalImageUrl,
      };

      onSave(itemData);
    } catch (error) {
      console.error("Error saving item:", error);
      alert("Error saving item");
    } finally {
      setIsSaving(false);
      setIsUploadingImage(false);
    }
  };

  if (!isOpen) return null;

  return (
    <Card ref={formRef} className="border-2 border-primary/50 bg-background">
      <CardContent className="p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h4 className="font-medium">
            {isEditMode ? "Edit Menu Item" : "Add New Menu Item"}
          </h4>
          <Button variant="ghost" size="icon" onClick={() => onToggle(false)}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Item Name */}
        <div>
          <label className="text-sm font-medium">Item Name</label>
          <Input
            placeholder="Enter item name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={isLoading || isSaving || isUploadingImage}
          />
        </div>

        {/* Description */}
        <div>
          <label className="text-sm font-medium">Description</label>
          <Textarea
            placeholder="Enter item description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={isLoading || isSaving || isUploadingImage}
            rows={2}
          />
        </div>

        {/* Image Upload */}
        <div>
          <label className="text-sm font-medium">Item Image</label>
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
                id="image-upload"
              />
              <label htmlFor="image-upload">
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2 cursor-pointer"
                  asChild
                >
                  <span>
                    <Upload className="h-4 w-4" />
                    {selectedImageFile ? "Change Image" : "Upload Image"}
                  </span>
                </Button>
              </label>
              <p className="text-xs text-muted-foreground mt-1">
                Upload an image for this item
              </p>
            </div>
          </div>
        </div>

        {/* Vegetarian Option */}
        <div>
          <label className="text-sm font-medium">Dietary Preference</label>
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
            <SelectTrigger className="cursor-pointer">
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
          <label className="text-sm font-medium">Pricing</label>
          <div className="flex gap-4 mt-2">
            <Button
              variant={!hasMultipleSizes ? "default" : "outline"}
              size="sm"
              onClick={() => setHasMultipleSizes(false)}
              disabled={isLoading || isSaving || isUploadingImage}
            >
              Single Price
            </Button>
            <Button
              variant={hasMultipleSizes ? "default" : "outline"}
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
            <label className="text-sm font-medium">Options and prices</label>
            {sizes.map((size, index) => (
              <div key={index} className="flex gap-2">
                <Input
                  placeholder="Option name (e.g., Small, Half, Large)"
                  value={size.size_name}
                  onChange={(e) =>
                    updateSize(index, "size_name", e.target.value)
                  }
                  className="flex-1"
                  disabled={isLoading || isSaving || isUploadingImage}
                />
                <Input
                  placeholder="Price"
                  type="number"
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
              Add Option
            </Button>
          </div>
        ) : (
          <div>
            <label className="text-sm font-medium">Price (Nu.)</label>
            <Input
              placeholder="Enter price"
              type="number"
              value={singlePrice}
              onChange={(e) => setSinglePrice(e.target.value)}
              disabled={isLoading || isSaving || isUploadingImage}
            />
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
                  ? "Update Item"
                  : "Save Item"}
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
      } else {
        console.error("❌ Failed to save menu item:", result.error);
        alert("Failed to save menu item: " + result.error);
      }
    } catch (error) {
      console.error("❌ Error saving menu item:", error);
      alert("Error saving menu item");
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
      } else {
        console.error("❌ Failed to update menu item:", result.error);
        alert("Failed to update menu item: " + result.error);
      }
    } catch (error) {
      console.error("❌ Error updating menu item:", error);
      alert("Error updating menu item");
    } finally {
      setIsUpdatingItem(false);
    }
  };

  const handleToggleAvailability = async (item: DatabaseMenuItem) => {
    try {
      setIsTogglingAvailability(item.id);
      const result = await updateMenuItem(item.id, {
        is_available: !item.is_available,
      });
      if (result.success && result.item) {
        onMenuItemUpdate?.(id, result.item);
      } else {
        alert("Failed to update availability");
      }
    } catch (error) {
      console.error("Error toggling availability:", error);
      alert("Error updating availability");
    } finally {
      setIsTogglingAvailability(null);
    }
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
      } else {
        alert("Failed to delete menu item");
      }
    } catch (error) {
      console.error("Error deleting menu item:", error);
      alert("Error deleting menu item");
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
          } else {
            alert("Failed to create category");
          }
        } catch {
          alert("Error creating category");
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
            alert("Failed to update category");
          }
        } catch (error) {
          console.error("❌ Error updating category:", error);
          alert("Error updating category");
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

  const getTotalItemCount = () => {
    return (
      existingItems.length + (showNewItemForm ? 1 : 0) + (editingItem ? 1 : 0)
    );
  };

  const formatItemPrice = (item: DatabaseMenuItem) => {
    if (!item.sizes || item.sizes.length === 0) return "Nu. 0";

    if (item.has_multiple_sizes) {
      const prices = item.sizes.map((s) => s.price);
      const minPrice = Math.min(...prices);
      const maxPrice = Math.max(...prices);
      return minPrice === maxPrice
        ? `Nu. ${minPrice}`
        : `Nu. ${minPrice} - ${maxPrice}`;
    } else {
      return `Nu. ${item.sizes[0]?.price || 0}`;
    }
  };

  if (isEditingLocal) {
    return (
      <Card className="border bg-background">
        <CardContent className="p-4 space-y-4">
          <Input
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
              className="border-primary text-primary"
              size="sm"
              onClick={handleCancelEdit}
              disabled={isCreatingCategory}
            >
              Cancel
            </Button>
            <Button
              className="bg-primary text-white"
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

  return (
    <>
      <Card className="border bg-background shadow-sm hover:shadow-md transition-shadow">
        <CardHeader className="p-4">
          <div className="flex items-center justify-between">
            <div
              className="flex items-center gap-3 flex-1 cursor-pointer"
              onClick={() => {
                const newOpenState = !isOpen;
                onOpenChange(newOpenState);
                if (!newOpenState) {
                  setEditingItem(null);
                  setShowNewItemForm(false);
                }
              }}
            >
              <div className="flex items-center justify-center w-8 h-8 rounded bg-primary/10 text-primary">
                <span className="text-lg font-medium">=</span>
              </div>
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-base font-medium">
                    {title || "Untitled Category"}
                  </span>
                  {kind === "drink" && (
                    <Badge variant="outline" className="text-xs">
                      Drinks
                    </Badge>
                  )}
                </div>
                {!isOpen && existingItems.length > 0 && (
                  <p className="text-sm text-muted-foreground">
                    {existingItems
                      .slice(0, 2)
                      .map((item) => item.name)
                      .join(", ")}
                    {existingItems.length > 2 &&
                      ` +${existingItems.length - 2} more`}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              {getTotalItemCount() > 0 && (
                <Badge variant="secondary" className="text-xs">
                  {getTotalItemCount()} items
                </Badge>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="h-8 w-8">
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
                    className="cursor-pointer"
                  >
                    <Edit className="mr-2 h-4 w-4" />
                    Edit Category
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => onDelete?.(id)}
                    className="cursor-pointer text-red-600 hover:text-red-700"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete Category
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                onClick={() => {
                  const newOpenState = !isOpen;
                  onOpenChange(newOpenState);
                  // Close edit forms when collapsing the category
                  if (!newOpenState) {
                    setEditingItem(null);
                    setShowNewItemForm(false);
                  }
                }}
              >
                {isOpen ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </Button>
            </div>
          </div>
        </CardHeader>

        {isOpen && (
          <CardContent className="px-4 pb-4 space-y-3">
            {/* Existing Items */}
            {existingItems.map((item) => (
              <React.Fragment key={item.id}>
                <Card className="border">
                  <CardContent className="p-3">
                    <div className="flex items-center gap-3">
                      {/* Item Image */}
                      <div className="relative w-12 h-12 rounded-md overflow-hidden flex-shrink-0">
                        <Image
                          src={item.image_url || "/default-food-img.png"}
                          alt={item.name}
                          fill
                          sizes="48px"
                          unoptimized
                          className="object-cover"
                        />
                      </div>

                      {/* Item Details */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <h4 className="text-sm font-medium truncate">
                            {item.name}
                          </h4>
                          {!item.is_available && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-red-100 text-red-700 shrink-0">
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
                          className={`text-sm font-medium ${item.is_available ? "text-primary" : "text-muted-foreground"}`}
                        >
                          {formatItemPrice(item)}
                        </div>
                        {item.has_multiple_sizes && item.sizes && (
                          <div className="text-xs text-muted-foreground">
                            {item.sizes
                              .map((s) => `${s.size_name}: Nu.${s.price}`)
                              .join(", ")}
                          </div>
                        )}
                      </div>

                      {/* Action Buttons */}
                      <div className="flex items-center gap-1 flex-shrink-0">
                        {item.is_vegetarian !== null && (
                          <div
                            className="px-3 py-2"
                            title={
                              item.is_vegetarian
                                ? "Vegetarian"
                                : "Non-Vegetarian"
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
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleToggleAvailability(item)}
                          disabled={
                            isTogglingAvailability === item.id ||
                            isDeletingItem === item.id
                          }
                          title={
                            item.is_available
                              ? "Mark as sold out"
                              : "Mark as available again"
                          }
                          className={
                            item.is_available
                              ? "text-green-600 hover:text-green-700 hover:bg-green-50"
                              : "text-muted-foreground hover:text-foreground"
                          }
                        >
                          {isTogglingAvailability === item.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : item.is_available ? (
                            <Eye className="h-3 w-3" />
                          ) : (
                            <EyeOff className="h-3 w-3" />
                          )}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setEditingItem(item)}
                          disabled={
                            isDeletingItem === item.id ||
                            isTogglingAvailability === item.id
                          }
                        >
                          <Edit className="h-3 w-3" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDeleteExistingItem(item.id)}
                          className="text-red-600 hover:text-red-700"
                          disabled={
                            isDeletingItem === item.id ||
                            isTogglingAvailability === item.id
                          }
                        >
                          {isDeletingItem === item.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Trash2 className="h-3 w-3" />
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

            {/* New Item Form */}
            {showNewItemForm && (
              <MenuItemForm
                isOpen={showNewItemForm}
                onToggle={setShowNewItemForm}
                onDelete={() => setShowNewItemForm(false)}
                onSave={handleSaveNewItem}
                isLoading={isCreatingItem}
              />
            )}

            {/* Add Item Button */}
            <Button
              variant="outline"
              className="w-full border-dashed border-primary text-primary hover:bg-primary/5"
              onClick={() => setShowNewItemForm(true)}
              disabled={
                showNewItemForm ||
                !!editingItem ||
                isCreatingItem ||
                isUpdatingItem ||
                !!isDeletingItem ||
                !!isTogglingAvailability
              }
            >
              <Plus className="h-4 w-4 mr-2" />
              Add Item to {title}
            </Button>

            {/* Empty State */}
            {existingItems.length === 0 && !showNewItemForm && !editingItem && (
              <div className="text-center py-6 text-muted-foreground">
                <p className="text-sm">No items in this category yet</p>
                <p className="text-xs mt-1">
                  Click the button above to add your first item
                </p>
              </div>
            )}
          </CardContent>
        )}
      </Card>
      <ConfirmDialog
        open={!!pendingDeleteItemId}
        title="Delete menu item?"
        description="This item will be permanently removed from this category."
        confirmLabel="Delete"
        destructive
        isPending={!!isDeletingItem}
        onConfirm={handleConfirmDeleteItem}
        onCancel={() => setPendingDeleteItemId(null)}
      />
    </>
  );
}
