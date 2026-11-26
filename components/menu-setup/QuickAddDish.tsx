"use client";

import { useId, useRef, useState } from "react";
import Image from "next/image";
import { ImagePlus, Loader2, Plus, Trash2, Upload } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/shadcn-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { createMenuItem, uploadMenuItemImage } from "@/lib/actions/menu/actions";
import { uploadImageWithCompression } from "@/lib/utils/upload-with-compression";
import { formatPrice } from "@/components/customer-menu/price";
import { parsePriceInput } from "@/lib/utils/price-input";
import VegMark from "@/components/customer-menu/VegMark";
import { cn } from "@/lib/utils";
import type { DatabaseMenuItem } from "./availability";

const DESCRIPTION_MAX = 240;
const PRICE_HELP = "Enter the price as a plain number, for example 150 or 1,200. No letters, no minus sign.";

type Diet = boolean | null; // true = vegetarian, false = non-vegetarian, null = not set
const DIET_OPTIONS: Array<{ value: Diet; label: string }> = [
  { value: null, label: "Not set" },
  { value: true, label: "Vegetarian" },
  { value: false, label: "Non-vegetarian" },
];

const fieldLabel = "text-xs font-semibold uppercase tracking-wide text-muted-foreground";
const control =
  "h-11 w-full rounded-md border border-input bg-background px-3 text-base shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-10 md:text-sm";

// The quick way to add a dish from anywhere on the Menu page: a drawer with the basics, a live picture of
// the dish as guests will see it, and "Save and add another" for adding several in a row.
export function QuickAddDish({
  categories,
  defaultCategoryId,
  onAdded,
}: {
  categories: Array<{ id: string; title: string }>;
  /** The category picked on the page, if any: the drawer starts on it. */
  defaultCategoryId: string | null;
  onAdded: (categoryId: string, item: DatabaseMenuItem) => void;
}) {
  const uid = useId();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState<"one" | "more" | null>(null);
  const [dragging, setDragging] = useState(false); // a file is being dragged over the photo area

  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [price, setPrice] = useState("");
  const [hasSizes, setHasSizes] = useState(false);
  const [sizes, setSizes] = useState<Array<{ size_name: string; price: string }>>([
    { size_name: "", price: "" },
  ]);
  const [description, setDescription] = useState("");
  const [diet, setDiet] = useState<Diet>(null);
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null);
  const [errors, setErrors] = useState<{ name?: string; price?: string; sizes?: string }>({});

  const resetDish = () => {
    if (photo) URL.revokeObjectURL(photo.url);
    setName("");
    setPrice("");
    setHasSizes(false);
    setSizes([{ size_name: "", price: "" }]);
    setDescription("");
    setPhoto(null);
    setErrors({});
  };

  const openDrawer = () => {
    resetDish();
    setDiet(null);
    setCategoryId(
      categories.some((c) => c.id === defaultCategoryId) ? (defaultCategoryId as string) : (categories[0]?.id ?? ""),
    );
    setOpen(true);
  };

  const pickPhoto = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Choose an image file for the photo.");
      return;
    }
    if (photo) URL.revokeObjectURL(photo.url);
    setPhoto({ file, url: URL.createObjectURL(file) });
  };

  // Every field is checked and the first problem is named beside it. A size row that is half filled is never
  // dropped quietly: it is reported by its number. A row left completely empty is simply ignored.
  const validate = () => {
    const next: typeof errors = {};
    let focusId: string | null = null;
    if (!name.trim()) {
      next.name = "Enter the dish name.";
      focusId = `${uid}-name`;
    }
    if (hasSizes) {
      let complete = 0;
      for (let i = 0; i < sizes.length && !next.sizes; i++) {
        const label = sizes[i].size_name.trim();
        const cost = sizes[i].price.trim();
        if (!label && !cost) continue;
        if (!label) next.sizes = `Size ${i + 1} needs a name.`;
        else if (!cost) next.sizes = `Size ${i + 1} (${label}) needs a price.`;
        else if (parsePriceInput(cost) === null) next.sizes = `Size ${i + 1} (${label}): ${PRICE_HELP}`;
        else {
          complete += 1;
          continue;
        }
        focusId ??= !label ? `${uid}-size-${i}` : `${uid}-size-${i}-price`;
      }
      if (!next.sizes && complete === 0) {
        next.sizes = "Add at least one size with a name and a price.";
        focusId ??= `${uid}-size-0`;
      }
    } else if (parsePriceInput(price) === null) {
      next.price = PRICE_HELP;
      focusId ??= `${uid}-price`;
    }
    setErrors(next);
    if (focusId) document.getElementById(focusId)?.focus();
    return !focusId;
  };

  const save = async (another: boolean) => {
    if (saving || !validate()) return;
    setSaving(another ? "more" : "one");
    try {
      let image_url: string | undefined;
      if (photo) {
        const uploaded = await uploadImageWithCompression(photo.file, uploadMenuItemImage);
        if (uploaded.success && uploaded.url) image_url = uploaded.url;
        else toast.error("The photo did not upload. The dish is saved with the standard photo.");
      }
      // validate() has already made sure every filled row is a clean name and price.
      const sizesData = hasSizes
        ? sizes
            .filter((s) => s.size_name.trim() && s.price.trim())
            .map((s) => ({ size_name: s.size_name.trim(), price: parsePriceInput(s.price) as number }))
        : [{ size_name: "Regular", price: parsePriceInput(price) as number }];

      const result = await createMenuItem({
        category_id: categoryId,
        name: name.trim(),
        description: description.trim(),
        image_url,
        is_vegetarian: diet,
        is_custom: true,
        has_multiple_sizes: hasSizes,
        sizes: sizesData,
      });
      if (!result.success || !result.item) {
        toast.error(result.error ? `Could not save the dish: ${result.error}` : "Could not save the dish.");
        return;
      }
      onAdded(categoryId, result.item);
      const categoryName = categories.find((c) => c.id === categoryId)?.title;
      toast.success(`${result.item.name} added${categoryName ? ` to ${categoryName}` : ""}`);
      if (another) {
        resetDish();
        nameRef.current?.focus();
      } else {
        setOpen(false);
      }
    } catch (error) {
      console.error("Error adding a dish:", error);
      toast.error("Could not save the dish. Try again.");
    } finally {
      setSaving(null);
    }
  };

  // What the guest card shows while the form is filled in.
  const shownPrices = (hasSizes ? sizes.map((s) => parsePriceInput(s.price)) : [parsePriceInput(price)]).filter(
    (n): n is number => n !== null,
  );
  const priceLabel =
    shownPrices.length === 0
      ? formatPrice(0)
      : hasSizes && shownPrices.length > 1
        ? `from ${formatPrice(Math.min(...shownPrices))}`
        : formatPrice(Math.min(...shownPrices));

  return (
    <>
      <Button
        onClick={openDrawer}
        disabled={categories.length === 0}
        title={categories.length === 0 ? "Add a category first" : undefined}
        className="h-11 gap-1.5 font-medium md:h-10"
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
        Add dish
      </Button>

      <Sheet open={open} onOpenChange={(next) => !saving && setOpen(next)}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
          <SheetHeader className="px-6 pb-3 pt-6 pr-12">
            <SheetTitle className="text-xl">Add a dish</SheetTitle>
            <SheetDescription>The basics are enough. It shows in its category as soon as you save.</SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-5 overflow-y-auto px-6 pb-6 pt-2">
            {/* A live picture of the dish as a guest sees it. */}
            <section aria-label="How guests see this dish" className="rounded-xl border bg-muted/40 p-3">
              <p className={fieldLabel}>How guests see this dish</p>
              <div className="mt-2 flex items-center gap-3 rounded-xl border bg-background p-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    {diet !== null && <VegMark isVeg={diet} decorative />}
                    <p className={cn("truncate font-medium", !name.trim() && "text-muted-foreground")}>
                      {name.trim() || "New dish"}
                    </p>
                  </div>
                  {description.trim() && (
                    <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{description.trim()}</p>
                  )}
                  <p className="mt-1 text-sm font-semibold tabular-nums">{priceLabel}</p>
                </div>
                {photo && (
                  <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg">
                    <Image src={photo.url} alt="" fill sizes="64px" unoptimized className="object-cover" />
                  </div>
                )}
              </div>
            </section>

            <div className="space-y-1.5">
              <label htmlFor={`${uid}-name`} className={fieldLabel}>
                Dish name
              </label>
              <Input
                id={`${uid}-name`}
                ref={nameRef}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ema Datshi"
                maxLength={80}
                aria-invalid={!!errors.name}
                aria-describedby={errors.name ? `${uid}-name-error` : undefined}
                className={cn(control, errors.name && "border-red-500")}
                autoFocus
              />
              {errors.name && (
                <p id={`${uid}-name-error`} className="text-sm text-red-600">
                  {errors.name}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor={`${uid}-category`} className={fieldLabel}>
                  Category
                </label>
                <select
                  id={`${uid}-category`}
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className={control}
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </div>
              {!hasSizes && (
                <div className="space-y-1.5">
                  <label htmlFor={`${uid}-price`} className={fieldLabel}>
                    Price (Nu.)
                  </label>
                  <Input
                    id={`${uid}-price`}
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    inputMode="decimal"
                    placeholder="250"
                    aria-invalid={!!errors.price}
                    aria-describedby={errors.price ? `${uid}-price-error` : undefined}
                    className={cn(control, "tabular-nums", errors.price && "border-red-500")}
                  />
                </div>
              )}
            </div>
            {errors.price && (
              <p id={`${uid}-price-error`} className="-mt-3 text-sm text-red-600">
                {errors.price}
              </p>
            )}

            {/* Sizes: only when the dish comes in more than one. */}
            <div className="space-y-2">
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm md:min-h-0">
                <input
                  type="checkbox"
                  checked={hasSizes}
                  onChange={(e) => setHasSizes(e.target.checked)}
                  className="h-4 w-4 accent-[hsl(var(--primary))]"
                />
                This dish comes in different sizes
              </label>
              {hasSizes && (
                <div className="space-y-2">
                  {sizes.map((s, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <Input
                        id={`${uid}-size-${i}`}
                        value={s.size_name}
                        onChange={(e) => setSizes(sizes.map((x, j) => (j === i ? { ...x, size_name: e.target.value } : x)))}
                        placeholder="Small"
                        aria-label={`Size ${i + 1} name`}
                        className={control}
                      />
                      <Input
                        id={`${uid}-size-${i}-price`}
                        value={s.price}
                        onChange={(e) => setSizes(sizes.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))}
                        inputMode="decimal"
                        placeholder="150"
                        aria-label={`Size ${i + 1} price`}
                        className={cn(control, "tabular-nums")}
                      />
                      {sizes.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setSizes(sizes.filter((_, j) => j !== i))}
                          aria-label={`Remove size ${i + 1}`}
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-red-600 md:h-10 md:w-10"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  ))}
                  {errors.sizes && <p className="text-sm text-red-600">{errors.sizes}</p>}
                  <Button type="button" variant="outline" size="sm" onClick={() => setSizes([...sizes, { size_name: "", price: "" }])}>
                    <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
                    Add a size
                  </Button>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`${uid}-description`} className={fieldLabel}>
                Description
              </label>
              <Textarea
                id={`${uid}-description`}
                value={description}
                onChange={(e) => setDescription(e.target.value.slice(0, DESCRIPTION_MAX))}
                rows={3}
                className="text-base md:text-sm"
              />
              <p className="text-xs text-muted-foreground tabular-nums">
                {description.length} of {DESCRIPTION_MAX} characters
              </p>
            </div>

            <fieldset className="space-y-1.5">
              <legend className={fieldLabel}>Dietary</legend>
              <div role="group" aria-label="Dietary" className="flex flex-wrap gap-2">
                {DIET_OPTIONS.map((o) => {
                  const active = diet === o.value;
                  return (
                    <button
                      key={o.label}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setDiet(o.value)}
                      className={cn(
                        "h-11 rounded-md border px-3.5 text-sm font-medium transition-colors md:h-9",
                        active ? "border-primary bg-primary/10 text-primary-ink" : "bg-background hover:bg-muted",
                      )}
                    >
                      {o.label}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <div className="space-y-1.5">
              <p className={fieldLabel}>Photo</p>
              <label
                htmlFor={`${uid}-photo`}
                // Dropping a file here is handled: without these two the browser would open the picture and
                // leave the page, losing everything typed into the form.
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  pickPhoto(e.dataTransfer.files?.[0]);
                }}
                className={cn(
                  "relative flex h-40 cursor-pointer flex-col items-center justify-center gap-2 overflow-hidden rounded-xl border border-dashed text-sm text-muted-foreground transition-colors hover:bg-muted",
                  dragging ? "border-primary bg-primary/10" : "bg-muted/40",
                )}
              >
                {photo ? (
                  <Image src={photo.url} alt="Chosen photo" fill sizes="400px" unoptimized className="object-cover" />
                ) : (
                  <>
                    <ImagePlus className="h-6 w-6" aria-hidden="true" />
                    Drop a photo here, or choose one
                  </>
                )}
              </label>
              <input
                id={`${uid}-photo`}
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={(e) => pickPhoto(e.target.files?.[0])}
              />
              <div className="flex items-center gap-2 pt-1">
                <Button type="button" variant="outline" size="sm" onClick={() => document.getElementById(`${uid}-photo`)?.click()}>
                  <Upload className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  {photo ? "Change photo" : "Upload photo"}
                </Button>
                {photo && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      URL.revokeObjectURL(photo.url);
                      setPhoto(null);
                    }}
                  >
                    Remove
                  </Button>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t bg-background px-6 py-4">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={!!saving}>
              Cancel
            </Button>
            <Button type="button" variant="outline" onClick={() => save(true)} disabled={!!saving}>
              {saving === "more" && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Save and add another
            </Button>
            <Button type="button" onClick={() => save(false)} disabled={!!saving}>
              {saving === "one" && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Save dish
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
