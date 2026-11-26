"use client";

import { useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/shadcn-button";
import { Input } from "@/components/ui/input";
import { ResponsiveModal } from "@/components/ui/ResponsiveModal";
import { createMenuCategory } from "@/lib/actions/menu/actions";
import type { MenuCategoryKind } from "@/lib/types/menu-management";
import { cn } from "@/lib/utils";
import { CategoryKindIcon } from "./CategoryKindIcon";

const CATEGORY_KIND_OPTIONS: Array<{ value: MenuCategoryKind; label: string }> =
  [
    { value: "food", label: "Food" },
    { value: "drink", label: "Drinks" },
  ];

// Adding a category happens in a small modal, so nothing is created until the owner presses Add. Pressing
// the button twice, or Enter twice, cannot make a second category: the first save locks the form.
export function AddCategoryDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (category: {
    id: string;
    name: string;
    kind: MenuCategoryKind;
  }) => void;
}) {
  const uid = useId();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<MenuCategoryKind>("food");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const lock = useRef(false); // set at once on the first press, before React re-renders the disabled button

  const close = (next: boolean) => {
    if (saving) return;
    onOpenChange(next);
    if (!next) {
      setName("");
      setKind("food");
      setError("");
    }
  };

  const submit = async () => {
    if (lock.current) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Enter a name for the category.");
      document.getElementById(`${uid}-name`)?.focus();
      return;
    }
    lock.current = true;
    setSaving(true);
    try {
      const result = await createMenuCategory({ name: trimmed, kind });
      if (result.success && result.category) {
        onCreated({
          id: result.category.id,
          name: result.category.name,
          kind: result.category.kind,
        });
        toast.success(`${result.category.name} created`);
        setName("");
        setKind("food");
        setError("");
        onOpenChange(false);
      } else {
        setError(
          result.error
            ? `Could not create the category: ${result.error}`
            : "Could not create the category.",
        );
      }
    } catch {
      setError("Could not create the category. Try again.");
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={close}
      locked={saving}
      title="Add a category"
      description="Categories group your dishes on the menu, like Starters or Hot drinks."
      className="sm:max-w-md"
      footer={
        <>
          <Button
            type="button"
            variant="ghost"
            onClick={() => close(false)}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={submit}
            disabled={saving || !name.trim()}
          >
            {saving && (
              <Loader2
                className="mr-2 h-4 w-4 animate-spin"
                aria-hidden="true"
              />
            )}
            {saving ? "Adding..." : "Add category"}
          </Button>
        </>
      }
    >
      <form
        className="space-y-5 pt-1"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="space-y-1.5">
          <label
            htmlFor={`${uid}-name`}
            className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
          >
            Category name
          </label>
          <Input
            id={`${uid}-name`}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (error) setError("");
            }}
            placeholder="Starters"
            maxLength={60}
            data-autofocus
            disabled={saving}
            aria-invalid={!!error}
            aria-describedby={error ? `${uid}-error` : undefined}
            className={cn(
              "h-11 w-full text-base md:h-10 md:text-sm",
              error && "border-red-500",
            )}
          />
          {error && (
            <p
              id={`${uid}-error`}
              role="alert"
              className="text-sm text-red-600"
            >
              {error}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <p
            id={`${uid}-kind`}
            className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
          >
            Shown under
          </p>
          <div
            role="group"
            aria-labelledby={`${uid}-kind`}
            className="flex gap-2"
          >
            {CATEGORY_KIND_OPTIONS.map((option) => {
              const active = kind === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  disabled={saving}
                  onClick={() => setKind(option.value)}
                  className={cn(
                    "flex h-14 flex-1 items-center justify-center gap-2.5 rounded-xl border px-3 text-sm font-medium transition-colors",
                    active
                      ? "border-primary bg-primary/10 text-primary-ink"
                      : "bg-background hover:bg-muted",
                  )}
                >
                  <CategoryKindIcon
                    kind={option.value}
                    label={false}
                    className={
                      active
                        ? "bg-primary/20"
                        : "bg-muted text-muted-foreground"
                    }
                  />
                  {option.label}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">
            Customers can switch between Food and Drinks on the menu.
          </p>
        </div>
        {/* Lets Enter submit from the name field. */}
        <button
          type="submit"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          disabled={saving}
        >
          Add category
        </button>
      </form>
    </ResponsiveModal>
  );
}
