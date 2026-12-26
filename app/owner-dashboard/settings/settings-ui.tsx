"use client";

// Shared building blocks for the Settings page, so every section reads the same way: the section's name and what
// it does on the left, its controls on a surface on the right (stacked on a phone), a quiet footer for the save
// action, and a few small pieces (switch, status pill, chip) that the native checkboxes used to stand in for.

import { useId, type ComponentType, type ReactNode } from "react";
import { cn } from "@/lib/utils";

type Icon = ComponentType<{ className?: string; strokeWidth?: number }>;

/** A labelled run of sections ("Checkout", "Kitchen", "Ordering"). Fades in, one group after the next. */
export function SettingsGroup({
  label,
  index = 0,
  children,
}: {
  label: string;
  index?: number;
  children: ReactNode;
}) {
  return (
    <div
      className="animate-in fade-in-0 slide-in-from-bottom-2 fill-mode-backwards duration-500 motion-reduce:animate-none"
      style={{ animationDelay: `${index * 70}ms` }}
    >
      <h2 className="text-sm font-semibold text-muted-foreground">{label}</h2>
      <div className="mt-3 divide-y divide-border/70 border-t border-border/70">{children}</div>
    </div>
  );
}

/**
 * One setting: title and explanation on the left, controls on a surface on the right (stacked on a phone). The left
 * column grows with the screen, so a big monitor gets more room for the words as well as for the controls.
 * `footer` is the strip under the controls where the save action lives; `aside` sits under the description (a
 * status pill, say).
 */
export function SettingsSection({
  icon: Icon,
  title,
  description,
  aside,
  footer,
  children,
}: {
  icon: Icon;
  title: string;
  description: ReactNode;
  aside?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-4 py-7 md:grid-cols-[14rem_minmax(0,1fr)] md:gap-10 lg:grid-cols-[16rem_minmax(0,1fr)] xl:grid-cols-[18rem_minmax(0,1fr)] xl:gap-14 2xl:grid-cols-[20rem_minmax(0,1fr)]">
      <header>
        <div className="flex items-center gap-2.5">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary-ink">
            <Icon className="size-[1.125rem]" strokeWidth={1.75} />
          </span>
          <h3 className="text-base font-semibold tracking-tight">{title}</h3>
        </div>
        <p className="mt-2.5 max-w-prose text-sm leading-relaxed text-muted-foreground text-pretty">{description}</p>
        {aside && <div className="mt-3">{aside}</div>}
      </header>

      <div className="min-w-0 overflow-hidden rounded-2xl border bg-card shadow-[0_1px_2px_rgba(60,40,20,0.05)]">
        <div className="flex flex-col p-5 sm:p-6">{children}</div>
        {footer && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/40 px-5 py-3 sm:px-6">
            {footer}
          </div>
        )}
      </div>
    </section>
  );
}

/** Left side of a footer: says whether there is anything to save. */
export function SaveState({ dirty, saved = "All changes saved" }: { dirty: boolean; saved?: string }) {
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
      <span
        aria-hidden
        className={cn("size-2 rounded-full transition-colors", dirty ? "bg-amber-500" : "bg-emerald-500/80")}
      />
      {dirty ? "Unsaved changes" : saved}
    </p>
  );
}

/** A real switch: a button with role=switch, so a keyboard and a screen reader can use it. */
export function ToggleSwitch({
  checked,
  onChange,
  disabled,
  label,
  description,
  badge,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
  description?: string;
  /** A small tag beside the label (a StatusPill). */
  badge?: ReactNode;
}) {
  const labelId = useId();
  return (
    <div className="flex items-center justify-between gap-6">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span id={labelId} className="text-sm font-medium">
            {label}
          </span>
          {badge}
        </p>
        {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors duration-200",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2",
          "disabled:cursor-not-allowed disabled:opacity-50",
          checked ? "bg-primary-strong" : "bg-stone-300",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "size-5 rounded-full bg-white shadow-sm transition-transform duration-200 ease-out",
            checked ? "translate-x-[1.625rem]" : "translate-x-1",
          )}
        />
      </button>
    </div>
  );
}

const tones = {
  good: "bg-emerald-50 text-emerald-700 ring-emerald-600/15",
  neutral: "bg-stone-100 text-stone-600 ring-stone-500/15",
  warn: "bg-amber-50 text-amber-800 ring-amber-600/20",
} as const;

/** A small status tag ("Included", "In use", "Ready"). */
export function StatusPill({
  tone = "neutral",
  children,
  className,
}: {
  tone?: keyof typeof tones;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** A choice you can tap on or off (the bar's categories). */
export function ChoiceChip({
  selected,
  onToggle,
  children,
}: {
  selected: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onToggle}
      className={cn(
        "inline-flex h-9 items-center gap-1.5 rounded-lg border px-3.5 text-sm font-medium transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2",
        selected
          ? "border-primary bg-primary/10 text-primary-ink"
          : "border-border bg-background text-muted-foreground hover:border-stone-400 hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** A numbered step ("1", "2", ...) in a short how-it-works list. */
export function StepNumber({ n }: { n: number }) {
  return (
    <span className="mt-px grid size-5 shrink-0 place-items-center rounded-full bg-copper-100 text-xs font-semibold tabular-nums text-copper-800">
      {n}
    </span>
  );
}

/**
 * Nothing here yet: an icon and two lines, with no box of its own (the section's surface is the box). It sits in the
 * middle of the card's free space, so a short card next to a tall one does not leave a gap under its text.
 */
export function EmptyNote({ icon: Icon, title, children }: { icon: Icon; title: string; children: ReactNode }) {
  return (
    <div className="my-auto flex flex-col items-center px-2 py-3 text-center">
      <span className="grid size-11 place-items-center rounded-full bg-muted text-muted-foreground">
        <Icon className="size-5" strokeWidth={1.75} />
      </span>
      <p className="mt-3 text-sm font-medium">{title}</p>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground text-pretty">{children}</p>
    </div>
  );
}

/** A loading placeholder shaped like a section's controls. */
export function SectionSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-hidden>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-11 animate-pulse rounded-lg bg-muted" />
      ))}
    </div>
  );
}

/** A section that could not load: what happened and a way to try again. */
export function SectionError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-destructive/5 px-4 py-3">
      <p className="text-sm text-destructive">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="rounded-md px-2 py-1 text-sm font-medium text-destructive underline underline-offset-4 hover:bg-destructive/10"
        >
          Try again
        </button>
      )}
    </div>
  );
}
