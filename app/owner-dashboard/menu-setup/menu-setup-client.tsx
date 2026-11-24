// app/owner-dashboard/menu-setup/menu-setup-client.tsx
"use client";

import CategoryTemplateSelector from "@/components/menu-setup/CategoryTemplateSelector";
import ItemTemplateSelector from "@/components/menu-setup/ItemTemplateSelector";
import MenuReview from "@/components/menu-setup/MenuReview";
import CategoryCard from "@/components/menu-setup/categoryCard";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/shadcn-button";
import { Input } from "@/components/ui/input";
import {
  CATEGORY_TEMPLATES,
  type CategoryTemplate,
} from "@/lib/data/menu-templates";
import { Plus, Search } from "lucide-react";
import * as React from "react";
import {
  completeMenuSetup,
  getCompleteMenu,
  getMenuSetupBootstrap,
  deleteMenuCategory,
  updateMenuCategory,
} from "@/lib/actions/menu/actions";
import type {
  MenuCategoryKind,
  MenuSetupData,
} from "@/lib/types/menu-management";
import { MenuSetupLoading } from "@/components/ui/dashboard-loading";
import { MenuSetupError } from "@/components/ui/dashboard-error";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import toast from "react-hot-toast";
import { setItemAvailability, type DatabaseMenuItem } from "@/components/menu-setup/availability";
import { ItemSearchResults, SoldOutToday } from "@/components/menu-setup/MenuQuickAccess";

// Consistent interface definition matching all components
interface SelectedCategory {
  template: CategoryTemplate;
  selectedItems: Array<{
    id: string;
    name: string;
    description: string;
    price: string;
    isCustom?: boolean;
    image?: string;
    isVegetarian?: boolean; // Add vegetarian status
  }>;
}

export type MenuBootstrap = Awaited<ReturnType<typeof getMenuSetupBootstrap>>;

export default function MenuSetupClient({
  initialBootstrap,
}: {
  /** Loaded on the server; null makes the page fetch it itself. */
  initialBootstrap: MenuBootstrap | null;
}) {
  // When the server already supplied a finished menu, start on the manage step.
  const initialSetup =
    initialBootstrap?.success && initialBootstrap.isSetupComplete
      ? initialBootstrap
      : null;

  const [currentStep, setCurrentStep] = React.useState<
    "template" | "items" | "review" | "manage"
  >(initialSetup ? "manage" : "template");
  const [selectedCategories, setSelectedCategories] = React.useState<
    SelectedCategory[]
  >([]);
  const [isQuickSetup, setIsQuickSetup] = React.useState(!initialSetup);
  const [isLoading, setIsLoading] = React.useState(initialBootstrap === null);
  const [error, setError] = React.useState<string | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const [isMenuAlreadySetup, setIsMenuAlreadySetup] = React.useState(
    !!initialSetup,
  );
  const [pendingDeleteCategoryId, setPendingDeleteCategoryId] = React.useState<
    string | null
  >(null);
  const [showQuickSetupConfirm, setShowQuickSetupConfirm] =
    React.useState(false);

  // For manual category management
  const [manualCategories, setManualCategories] = React.useState<
    Array<{
      id: string;
      title: string;
      kind: MenuCategoryKind;
      isOpen: boolean;
      isEditing?: boolean;
    }>
  >(
    (initialSetup?.categories ?? []).map((category) => ({
      id: category.id,
      title: category.name,
      kind: category.kind ?? "food",
      isOpen: false,
      isEditing: false,
    })),
  );

  // Narrows the category list on the manage screen and lists matching dishes from every category;
  // blank shows everything.
  const [categorySearch, setCategorySearch] = React.useState("");
  // The dish whose sold-out switch is saving, from the Sold out today list or the search results.
  const [togglingItemId, setTogglingItemId] = React.useState<string | null>(null);

  // State for complete menu data (categories with items)
  const [completeMenuData, setCompleteMenuData] = React.useState<
    Array<{
      id: string;
      name: string;
      items: Array<{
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
      }>;
    }>
  >(initialSetup?.categories ?? []);

  // Function to handle step navigation with scroll to top
  const navigateToStep = (step: "template" | "items" | "review" | "manage") => {
    setCurrentStep(step);
    // Scroll to top of the page smoothly
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  // Check menu setup status on component mount
  React.useEffect(() => {
    // The server already supplied the setup status and menu.
    if (initialBootstrap !== null) return;
    async function checkSetupStatus() {
      try {
        setIsLoading(true);
        const result = await getMenuSetupBootstrap();

        if (result.success && result.isSetupComplete) {
          setIsMenuAlreadySetup(true);
          setIsQuickSetup(false);
          setCurrentStep("manage");
          const categories = result.categories || [];

          // Store complete menu data for CategoryCard
          setCompleteMenuData(categories);

          // Convert to simple format for management state
          const convertedCategories = categories.map((category) => ({
            id: category.id,
            title: category.name,
            kind: category.kind ?? "food",
            isOpen: false,
            isEditing: false,
          }));
          setManualCategories(convertedCategories);
        }
      } catch (error) {
        console.error("❌ Error checking menu setup status:", error);
        setError("Failed to load menu setup status. Please try again.");
      } finally {
        setIsLoading(false);
      }
    }

    checkSetupStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const progress = React.useMemo(() => {
    switch (currentStep) {
      case "template":
        return 25;
      case "items":
        return 50;
      case "review":
        return 75;
      case "manage":
        return 100;
      default:
        return 0;
    }
  }, [currentStep]);

  const handleCategorySelection = (categories: typeof CATEGORY_TEMPLATES) => {
    const newSelectedCategories: SelectedCategory[] = categories.map(
      (template) => ({
        template,
        selectedItems: [], // Will be filled in next step
      }),
    );
    setSelectedCategories(newSelectedCategories);
    navigateToStep("items");
  };

  const handleItemSelection = (
    categoryId: string,
    items: SelectedCategory["selectedItems"],
  ) => {
    setSelectedCategories((prev) =>
      prev.map((cat) =>
        cat.template.id === categoryId ? { ...cat, selectedItems: items } : cat,
      ),
    );
  };

  const handleUpdateCategory = (
    categoryId: string,
    updatedCategory: SelectedCategory,
  ) => {
    setSelectedCategories((prev) =>
      prev.map((cat) =>
        cat.template.id === categoryId ? updatedCategory : cat,
      ),
    );
  };

  const handleSaveCategory = async (
    categoryId: string,
    newTitle: string,
    kind: MenuCategoryKind,
  ) => {
    if (categoryId.startsWith("temp-")) {
      // Remove the temporary category from local state - CategoryCard will refresh the page
      setManualCategories((categories) =>
        categories.filter((category) => category.id !== categoryId),
      );
    } else {
      try {
        // First update the database
        const result = await updateMenuCategory(categoryId, {
          name: newTitle.trim(),
          kind,
        });

        if (result.success) {
          // Then update local state
          setManualCategories((categories) =>
            categories.map((category) =>
              category.id === categoryId
                ? { ...category, title: newTitle, kind, isEditing: false }
                : category,
            ),
          );

          // Also update the complete menu data
          setCompleteMenuData((menuData) =>
            menuData.map((category) =>
              category.id === categoryId
                ? { ...category, name: newTitle }
                : category,
            ),
          );
        } else {
          toast.error(
            result.error
              ? `Could not save the category: ${result.error}`
              : "Could not save the category.",
          );
        }
      } catch {
        toast.error("Could not save the category. Try again.");
      }
    }
  };

  // Updated handleFinishSetup to fetch fresh data from database
  const handleFinishSetup = async () => {
    try {
      setIsSaving(true);

      // Convert selectedCategories to MenuSetupData format
      const setupData: MenuSetupData = {
        categories: selectedCategories
          .filter((cat) => cat.selectedItems.length > 0)
          .map((cat) => ({
            template_id: cat.template.id,
            name: cat.template.name,
            description: cat.template.description,
            items: cat.selectedItems.map((item) => ({
              name: item.name,
              description: item.description,
              price: item.price,
              image_url: item.image,
              is_vegetarian: item.isVegetarian, // Use the vegetarian status from item
              template_item_id: item.isCustom
                ? undefined
                : `${cat.template.id}-${item.name}`,
              is_custom: item.isCustom || false,
            })),
          })),
      };

      // console.log("💾 Saving menu setup data:", setupData);
      const result = await completeMenuSetup(setupData);

      if (!result.success) {
        throw new Error(result.error || "Failed to save menu");
      }

      // console.log("✅ Menu setup saved successfully");

      // 🔥 KEY FIX: Fetch fresh data from database instead of using frontend state
      // console.log("📋 Fetching fresh menu data from database...");
      const menuResult = await getCompleteMenu();

      if (menuResult.success && menuResult.categories) {
        // console.log("📋 Fresh menu data:", menuResult.categories);

        // Store complete menu data for CategoryCard (with items!)
        setCompleteMenuData(menuResult.categories);

        // Convert to simple format for management state using REAL database IDs
        const convertedCategories = menuResult.categories.map((category) => ({
          id: category.id, // ✅ Real database ID
          title: category.name, // ✅ Real database name
          kind: category.kind ?? "food",
          isOpen: false,
          isEditing: false,
        }));

        // console.log(
        //   "🏷️ Converted categories with real IDs:",
        //   convertedCategories
        // );
        setManualCategories(convertedCategories);

        // Update state flags
        navigateToStep("manage");
        setIsQuickSetup(false);
        setIsMenuAlreadySetup(true);

        // Show success message
        toast.success(result.message || "Menu saved");
      } else {
        console.error("❌ Failed to fetch fresh menu data:", menuResult.error);
        // Fallback - reload the page to get fresh data
        window.location.reload();
      }
    } catch (error) {
      console.error("❌ Error saving menu setup:", error);
      toast.error("Could not save the menu. Try again.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddManualCategory = () => {
    // console.log("➕ Adding manual category");
    const newCategory = {
      id: `temp-category-${Date.now()}`, // Use temp- prefix for local categories
      title: "",
      kind: "food" as MenuCategoryKind,
      isOpen: true,
      isEditing: true,
    };
    // console.log("🆕 New category object:", newCategory);
    // The add button sits at the top, so the new card goes to the top too, where the owner is looking.
    setManualCategories((prev) => [newCategory, ...prev]);
    setCategorySearch("");
  };

  // Handler for menu item operations
  const handleMenuItemAdd = (
    categoryId: string,
    newItem: {
      id: string;
      name: string;
      description?: string;
      image_url?: string;
      is_available: boolean;
      is_vegetarian: boolean | null;
      has_multiple_sizes: boolean;
      sizes?: Array<{
        id: string;
        size_name: string;
        price: number;
      }>;
    },
  ) => {
    // Update completeMenuData by adding the new item to the correct category
    setCompleteMenuData((prevData) =>
      prevData.map((category) =>
        category.id === categoryId
          ? {
              ...category,
              items: [...category.items, newItem],
            }
          : category,
      ),
    );
  };

  const handleMenuItemUpdate = (
    categoryId: string,
    updatedItem: {
      id: string;
      name: string;
      description?: string;
      image_url?: string;
      is_available: boolean;
      is_vegetarian: boolean | null;
      has_multiple_sizes: boolean;
      sizes?: Array<{
        id: string;
        size_name: string;
        price: number;
      }>;
    },
  ) => {
    // Update completeMenuData by replacing the updated item
    setCompleteMenuData((prevData) =>
      prevData.map((category) =>
        category.id === categoryId
          ? {
              ...category,
              items: category.items.map((item) =>
                item.id === updatedItem.id ? updatedItem : item,
              ),
            }
          : category,
      ),
    );
  };

  const handleMenuItemDelete = (categoryId: string, itemId: string) => {
    // Update completeMenuData by removing the deleted item
    setCompleteMenuData((prevData) =>
      prevData.map((category) =>
        category.id === categoryId
          ? {
              ...category,
              items: category.items.filter((item) => item.id !== itemId),
            }
          : category,
      ),
    );
  };

  // Handler for new category creation
  const handleCategoryCreate = (
    tempId: string,
    newCategory: { id: string; name: string; kind: MenuCategoryKind },
  ) => {
    // Replace the temporary category with the real database category
    setManualCategories((categories) =>
      categories.map((category) =>
        category.id === tempId
          ? {
              id: newCategory.id, // Use real database ID
              title: newCategory.name, // Use real database name
              kind: newCategory.kind,
              isOpen: false,
              isEditing: false,
            }
          : category,
      ),
    );

    // Add the new category to completeMenuData with empty items array
    setCompleteMenuData((prevData) => [
      ...prevData,
      {
        id: newCategory.id,
        name: newCategory.name,
        items: [],
      },
    ]);
  };

  const handleCategoryOpenChange = (categoryId: string, isOpen: boolean) => {
    setManualCategories((categories) =>
      categories.map((category) =>
        category.id === categoryId ? { ...category, isOpen } : category,
      ),
    );
  };
  const handleDeleteCategory = async (categoryId: string) => {
    // Check if this is a temporary category (not yet saved to database)
    const isTemporaryCategory = categoryId.startsWith("temp-");

    if (isTemporaryCategory) {
      // For temporary categories, just remove from local state
      setManualCategories((categories) =>
        categories.filter((category) => category.id !== categoryId),
      );
      return;
    }

    // For real database categories, show confirm dialog
    setPendingDeleteCategoryId(categoryId);
  };

  const handleConfirmDeleteCategory = async () => {
    if (!pendingDeleteCategoryId) return;
    const categoryId = pendingDeleteCategoryId;
    setPendingDeleteCategoryId(null);

    try {
      const result = await deleteMenuCategory(categoryId);

      if (result.success) {
        setManualCategories((categories) =>
          categories.filter((category) => category.id !== categoryId),
        );
        setCompleteMenuData((menuData) =>
          menuData.filter((category) => category.id !== categoryId),
        );
        toast.success("Category deleted");
      } else {
        toast.error(
          result.error
            ? `Could not delete the category: ${result.error}`
            : "Could not delete the category.",
        );
      }
    } catch (error) {
      console.error("❌ Error deleting category:", error);
      toast.error("Could not delete the category. Try again.");
    }
  };

  // Sold out / available again from the quick list or the search results: the same action as the dish row.
  const handleQuickToggleAvailability = async (
    categoryId: string,
    item: DatabaseMenuItem,
  ) => {
    setTogglingItemId(item.id);
    const updated = await setItemAvailability(item);
    if (updated) handleMenuItemUpdate(categoryId, updated);
    setTogglingItemId(null);
  };

  const startQuickSetup = () => {
    if (isMenuAlreadySetup) {
      setShowQuickSetupConfirm(true);
      return;
    }
    doStartQuickSetup();
  };

  const doStartQuickSetup = () => {
    setIsQuickSetup(true);
    navigateToStep("template");
    setSelectedCategories([]);
  };

  // A card that is still being filled in (no name yet) stays visible whatever is typed in the search box.
  const searchText = categorySearch.trim().toLowerCase();
  const visibleCategories = searchText
    ? manualCategories.filter(
        (category) =>
          !category.title || category.title.toLowerCase().includes(searchText),
      )
    : manualCategories;

  const hasDishMatch =
    !!searchText &&
    completeMenuData.some((category) =>
      category.items.some((item) => item.name.toLowerCase().includes(searchText)),
    );

  // Loading state
  if (isLoading) {
    return <MenuSetupLoading />;
  }

  // Error state
  if (error) {
    return (
      <MenuSetupError
        message={error}
        onRetry={() => {
          setError(null);
          setIsLoading(true);
          // Re-run the setup check logic
          React.startTransition(() => {
            window.location.reload();
          });
        }}
      />
    );
  }

  if (!isQuickSetup) {
    // Manual category management view
    return (
      <>
        <ConfirmDialog
          open={!!pendingDeleteCategoryId}
          title="Delete category?"
          description="This will also delete all items in this category. This action cannot be undone."
          confirmLabel="Delete"
          destructive
          onConfirm={handleConfirmDeleteCategory}
          onCancel={() => setPendingDeleteCategoryId(null)}
        />
        <ConfirmDialog
          open={showQuickSetupConfirm}
          title="Start Quick Setup?"
          description="You already have a menu setup. Starting quick setup will help you add more categories."
          confirmLabel="Continue"
          onConfirm={() => {
            setShowQuickSetupConfirm(false);
            doStartQuickSetup();
          }}
          onCancel={() => setShowQuickSetupConfirm(false)}
        />
        <PageShell>
          <PageHeader
            title="Menu"
            description="Your categories and dishes"
            actions={
              /* Only show template button if menu is NOT already setup */
              !isMenuAlreadySetup ? (
                <Button onClick={startQuickSetup} variant="outline">
                  <Plus className="h-4 w-4 mr-2" />
                  Quick setup
                </Button>
              ) : undefined
            }
          />

          <SoldOutToday
            categories={completeMenuData}
            togglingId={togglingItemId}
            onToggle={handleQuickToggleAvailability}
          />

          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                value={categorySearch}
                onChange={(e) => setCategorySearch(e.target.value)}
                placeholder="Search the menu"
                aria-label="Search dishes and categories"
                className="h-11 pl-9 text-base md:h-9 md:text-sm"
              />
            </div>
            <Button
              variant="outline"
              className="shrink-0 border-primary text-primary-ink"
              onClick={handleAddManualCategory}
            >
              <Plus className="h-4 w-4 mr-1" />
              Add category
            </Button>
          </div>

          <ItemSearchResults
            categories={completeMenuData}
            query={categorySearch}
            togglingId={togglingItemId}
            onToggle={handleQuickToggleAvailability}
          />

          <div className="space-y-4">
            {manualCategories.length === 0 && !searchText && (
              <div className="rounded-lg border border-dashed px-4 py-10 text-center">
                <p className="text-sm text-muted-foreground">
                  No categories yet. Add a category, then add dishes to it.
                </p>
                <Button className="mt-3" onClick={handleAddManualCategory}>
                  <Plus className="h-4 w-4 mr-1" />
                  Add category
                </Button>
              </div>
            )}
            {visibleCategories.length === 0 && searchText && !hasDishMatch && (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No dishes or categories match &ldquo;{categorySearch.trim()}&rdquo;.
              </p>
            )}
            {visibleCategories.map((category) => {
              // Find the corresponding menu data for this category
              const menuData = completeMenuData.find(
                (menuCat) => menuCat.id === category.id,
              );
              const existingItems = menuData?.items || [];

              return (
                <CategoryCard
                  key={category.id}
                  id={category.id}
                  title={category.title}
                  kind={category.kind}
                  isOpen={category.isOpen}
                  isEditing={category.isEditing}
                  existingItems={existingItems}
                  onOpenChange={(isOpen) =>
                    handleCategoryOpenChange(category.id, isOpen)
                  }
                  onDelete={() => handleDeleteCategory(category.id)}
                  onSave={handleSaveCategory}
                  onCategoryCreate={handleCategoryCreate}
                  onMenuItemAdd={handleMenuItemAdd}
                  onMenuItemUpdate={handleMenuItemUpdate}
                  onMenuItemDelete={handleMenuItemDelete}
                />
              );
            })}
          </div>
        </PageShell>
      </>
    );
  }

  return (
    <PageShell narrow>
      {/* Header */}
      <div>
        <PageHeader
          title="Menu"
          description={
            isMenuAlreadySetup
              ? "Quick setup: add more categories to your existing menu"
              : "Quick setup: set up your menu in minutes using our templates"
          }
        />

        {/* Progress Bar */}
        <div className="mt-6 space-y-2">
          <Progress value={progress} className="h-2" />
          <div className="flex justify-between text-sm text-muted-foreground">
            <span
              className={
                currentStep === "template" ? "text-primary-ink font-medium" : ""
              }
            >
              Choose Categories
            </span>
            <span
              className={
                currentStep === "items" ? "text-primary-ink font-medium" : ""
              }
            >
              Select Items
            </span>
            <span
              className={
                currentStep === "review" ? "text-primary-ink font-medium" : ""
              }
            >
              Review & Customize
            </span>
            <span
              className={
                currentStep === "manage" ? "text-primary-ink font-medium" : ""
              }
            >
              Manage Menu
            </span>
          </div>
        </div>
      </div>

      {/* Step Content */}
      <div className="min-h-[500px]">
        {currentStep === "template" && (
          <CategoryTemplateSelector
            templates={CATEGORY_TEMPLATES}
            onNext={handleCategorySelection}
          />
        )}

        {currentStep === "items" && (
          <ItemTemplateSelector
            selectedCategories={selectedCategories}
            onItemSelection={handleItemSelection}
            onNext={() => navigateToStep("review")}
            onBack={() => navigateToStep("template")}
          />
        )}

        {currentStep === "review" && (
          <MenuReview
            selectedCategories={selectedCategories}
            onBack={() => navigateToStep("items")}
            onFinish={handleFinishSetup}
            onUpdateCategory={handleUpdateCategory}
            isLoading={isSaving}
          />
        )}
      </div>

      {/* Footer Actions */}
      {currentStep === "template" && (
        <div className="mt-8 pt-6 border-t flex justify-center">
          <Button
            variant="ghost"
            onClick={() => {
              setIsQuickSetup(false);
              navigateToStep("manage");
            }}
          >
            Skip and manage manually
          </Button>
        </div>
      )}
    </PageShell>
  );
}
