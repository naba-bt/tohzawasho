"use client";

import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { cn } from "@/lib/utils";

// One settings section. On a wide screen the title and what it does sit on the left and the controls on
// the right; on a phone they stack. Every section is the same shape so the page reads as one list.
export function SettingsSection({
  icon,
  title,
  description,
  children,
  className,
  variant = "page",
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
  /** "page": two columns on a wide screen, for the Settings page. "card": always stacked in a bordered card, for use inside other pages (Setup). */
  variant?: "page" | "card";
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        "grid gap-5",
        variant === "page"
          ? "py-8 first:pt-0 lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)] lg:gap-12"
          : "rounded-xl border bg-background p-5",
        className,
      )}
    >
      <div className="space-y-1.5">
        <div className="flex items-center gap-2.5">
          {icon && (
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary-ink">
              {icon}
            </span>
          )}
          <h2 className="text-base font-semibold">{title}</h2>
        </div>
        {description && (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      <div className={cn("min-w-0 space-y-4", variant === "page" && "max-w-xl")}>{children}</div>
    </section>
  );
}

// The Save button of a section, with its state beside it: "Unsaved changes" while there is something to
// save, "Saved" when there is not. The button is grey and disabled when nothing changed.
export function SaveRow({
  dirty,
  pending,
  label,
  onClick,
  type = "button",
}: {
  dirty: boolean;
  pending: boolean;
  label: string;
  onClick?: () => void;
  type?: "button" | "submit";
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 pt-1">
      <Button
        type={type}
        onClick={onClick}
        disabled={pending || !dirty}
        className="min-w-36"
      >
        {pending ? "Saving..." : label}
      </Button>
      <p
        role="status"
        className={cn(
          "flex items-center gap-1.5 text-sm",
          dirty ? "font-medium text-foreground" : "text-muted-foreground",
        )}
      >
        {dirty ? (
          <>
            <span
              aria-hidden
              className="h-2 w-2 rounded-full bg-primary"
            />
            Unsaved changes
          </>
        ) : (
          <>
            <Check aria-hidden className="h-4 w-4" />
            Saved
          </>
        )}
      </p>
    </div>
  );
}

// An accessible on/off switch: a button with role="switch", a 44px tap target and a visible track.
// Name it with aria-labelledby (or aria-label); its state is announced from aria-checked.
export function ToggleSwitch({
  checked,
  onCheckedChange,
  disabled,
  ...aria
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
  "aria-labelledby"?: string;
  "aria-label"?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className="group inline-flex h-11 w-14 shrink-0 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
      {...aria}
    >
      <span
        aria-hidden
        className={cn(
          "relative h-6 w-11 rounded-full transition-colors duration-150",
          checked ? "bg-primary-strong" : "bg-gray-300",
        )}
      >
        <span
          className={cn(
            "absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-150",
            checked && "translate-x-5",
          )}
        />
      </span>
    </button>
  );
}
