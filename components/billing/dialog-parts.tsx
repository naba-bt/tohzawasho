"use client";
// components/billing/dialog-parts.tsx
// What the dialogs of the platform's Billing page (BillingDialogs) and of the restaurant's own (MyPlanActions) are made of. Each says
// what it will do before it is done, with the figures the server worked out.
import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { ResponsiveModal } from "@/components/ui/ResponsiveModal";
import { Button } from "@/components/ui/shadcn-button";
import { attempt } from "@/lib/client/stale-build";
import type { InvoiceDraft, PlanChoice } from "@/lib/plans/invoicing";
import { PERIODS, PLAN_PRICES, PLANS, type Plan } from "@/lib/plans/prices";
import { choiceText, daysText, nu, PERIOD_NAMES, PLAN_NAMES } from "@/lib/plans/words";
import { cn } from "@/lib/utils";

type Saved<T> = { success: true; data: T } | { success: false; error: string };

/** The frame of every dialog here: the form, the error under it, and a button that cannot be pressed twice. */
export function ActionDialog<T>({
  title,
  description,
  confirmLabel,
  destructive = false,
  save,
  done,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  confirmLabel: string;
  destructive?: boolean;
  save: () => Promise<Saved<T>>;
  /** What to say once it is saved. */
  done: (data: T) => string;
  onClose: () => void;
  children?: ReactNode;
}) {
  const form = useId();
  const router = useRouter();
  const [saving, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    start(async () => {
      const result = await attempt(save);
      if (!result.ok) return setError("Could not reach the server. Reload the page to see whether this was saved before trying again.");
      if (!result.value.success) {
        setError(result.value.error);
        return router.refresh(); // somebody else may have changed it: the page behind the dialog shows how it is now
      }
      toast.success(done(result.value.data));
      onClose();
    });
  };

  return (
    <ResponsiveModal
      open
      onOpenChange={(open) => !open && onClose()}
      locked={saving}
      title={title}
      description={description}
      className="sm:max-w-lg"
      footer={
        <>
          <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={saving}>
            Close
          </Button>
          <Button type="submit" form={form} size="touch" variant={destructive ? "destructive" : "default"} disabled={saving}>
            {saving ? "Saving…" : confirmLabel}
          </Button>
        </>
      }
    >
      <form id={form} onSubmit={submit} noValidate className="space-y-4">
        {children}
        {error && (
          <p role="alert" className="rounded-lg bg-status-late-soft px-3 py-2.5 text-sm text-status-late-ink">
            {error}
          </p>
        )}
      </form>
    </ResponsiveModal>
  );
}

/** One of a few. Real radio buttons, so the keyboard and a screen reader treat them as one question. */
export function Choices<V extends string>({ legend, value, onChange, options, columns = false }: {
  legend: string;
  value: V;
  onChange: (value: V) => void;
  options: Array<{ value: V; label: string; detail?: string }>;
  columns?: boolean;
}) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">{legend}</legend>
      <div className={cn("grid gap-2", columns && "grid-cols-2")}>
        {options.map((option) => (
          <label
            key={option.value}
            className={cn(
              "flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border px-3.5 py-3 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
              value === option.value ? "border-primary-strong bg-copper-50 ring-1 ring-primary-strong" : "hover:bg-muted",
            )}
          >
            <input type="radio" name={name} checked={value === option.value} onChange={() => onChange(option.value)} className="mt-0.5 size-4 shrink-0 accent-primary-strong" />
            <span className="min-w-0">
              <span className="block font-medium">{option.label}</span>
              {option.detail && <span className="block text-muted-foreground">{option.detail}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The box with the figures of a dialog, always the first thing in it. */
export const FIGURES = "rounded-xl bg-copper-50 px-4 py-3.5 text-sm";
const ROW = "flex items-baseline justify-between gap-4";

/** What will be invoiced, line by line, as it will stand on the invoice. */
export function DraftLines({ draft }: { draft: InvoiceDraft }) {
  const difference = draft.kind === "upgrade" && draft.continues_period; // for days that are already paid as Basic
  return (
    <dl className={cn("space-y-1", FIGURES)}>
      <div className={ROW}>
        <dt className="font-medium">
          {difference ? "Difference between Basic and Premium" : choiceText(draft)}
          <span className="block font-normal text-muted-foreground">{daysText(draft.covers_from, draft.covers_to)}</span>
        </dt>
        <dd className="shrink-0 tabular-nums">{nu(draft.amount)}</dd>
      </div>
      {draft.credit > 0 && (
        <div className={ROW}>
          <dt>Unused Basic days</dt>
          <dd className="shrink-0 tabular-nums">- {nu(draft.credit)}</dd>
        </div>
      )}
      <div className={cn(ROW, "!mt-3 border-t border-copper-200 pt-2.5 font-semibold")}>
        <dt>Total</dt>
        <dd className="shrink-0 font-heading text-xl tabular-nums tracking-tight">{nu(draft.total)}</dd>
      </div>
    </dl>
  );
}

/** The plan and how it is paid, with the prices. `details` says what a plan is, to whoever may not know it. */
export function PlanChoices({ choice, onChange, details }: { choice: PlanChoice; onChange: (choice: PlanChoice) => void; details?: Record<Plan, string> }) {
  return (
    <>
      <Choices
        legend="Plan"
        columns
        value={choice.plan}
        onChange={(plan) => onChange({ ...choice, plan })}
        options={PLANS.map((plan) => ({ value: plan, label: PLAN_NAMES[plan], detail: details?.[plan] }))}
      />
      <Choices
        legend="Paid"
        columns
        value={choice.period}
        onChange={(period) => onChange({ ...choice, period })}
        options={PERIODS.map((period) => ({ value: period, label: PERIOD_NAMES[period], detail: nu(PLAN_PRICES[choice.plan][period]) }))}
      />
    </>
  );
}
