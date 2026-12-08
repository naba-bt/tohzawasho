"use client";

// The checkout discount control (billing 5/5, issue #159), shared by the payment dialog and the combined one.
//
// Kept deliberately small. With no discount it is one quiet "Add discount" button, so taking a payment is exactly as
// before. Pressing it opens a short form: Nu. or %, how much, and a reason (a few quick reasons, or type your own).
// Once applied it is one line saying how much came off and why, with Edit and Remove.
//
// It does no money arithmetic. It checks what was typed with the same rules as the server (parseDiscountInput), then asks
// the parent to put it to the server, which works out every figure and sends back the new total. A refusal ("more than
// the bill", "leaves nothing to pay") comes back in words and is shown here, so what is on screen is always the server's.

import { useState } from "react";
import { Tag } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DISCOUNT_REASON_MAX, parseDiscountInput } from "@/lib/billing/discount";
import type { CheckoutDiscountDTO } from "@/lib/types/order";

const QUICK_REASONS = ["Regular guest", "Staff meal", "Birthday", "Complaint"] as const;

const money = (value: number) => `Nu. ${value.toFixed(2)}`;
/** "10%" or "Nu. 50.00": what the owner typed, in the words they typed it. */
const entered = (d: CheckoutDiscountDTO) => (d.type === "percent" ? `${Number(d.value.toFixed(2))}%` : money(d.value));

type Props = {
  /** What is applied now, or null. */
  applied: CheckoutDiscountDTO | null;
  /** How much the server took off with it, in Nu. */
  amountOff: number;
  /** The server's reason for refusing the last try, when it did. */
  error: string | null;
  /** The server is checking a discount right now. */
  busy: boolean;
  /** Locked while the payment itself is going through. */
  disabled?: boolean;
  /** Put the discount to the server. Resolves true when it was accepted (the form then closes). */
  onApply: (discount: CheckoutDiscountDTO) => Promise<boolean>;
  onRemove: () => Promise<void> | void;
  /** `combined` words the helper text for a bill of several tables. */
  combined?: boolean;
  /** Just the button, with no helper text, for a row of small actions. */
  compact?: boolean;
};

export default function DiscountControl({ applied, amountOff, error, busy, disabled, onApply, onRemove, combined, compact }: Props) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<"fixed" | "percent">(applied?.type ?? "percent");
  const [valueText, setValueText] = useState(applied ? String(applied.value) : "");
  const [reason, setReason] = useState(applied?.reason ?? "");
  const [problem, setProblem] = useState<string | null>(null);

  const openForm = () => {
    setType(applied?.type ?? "percent");
    setValueText(applied ? String(applied.value) : "");
    setReason(applied?.reason ?? "");
    setProblem(null);
    setOpen(true);
  };

  const submit = async () => {
    const parsed = parseDiscountInput({ type, value: valueText, reason });
    if (!parsed.ok) {
      setProblem(parsed.error);
      return;
    }
    setProblem(null);
    if (await onApply(parsed.discount)) setOpen(false);
  };

  if (open) {
    const shown = problem ?? error;
    return (
      <div className={`space-y-3 rounded-lg border p-3 ${compact ? "w-full" : ""}`} data-testid="discount-form">
        <div className="flex items-end gap-2">
          <div role="group" aria-label="Discount type" className="flex shrink-0 overflow-hidden rounded-md border">
            {(["percent", "fixed"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={type === option}
                onClick={() => setType(option)}
                className={`px-3 py-2 text-sm font-medium ${type === option ? "bg-primary text-primary-foreground" : "bg-background hover:bg-muted"}`}
              >
                {option === "percent" ? "%" : "Nu."}
              </button>
            ))}
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <Label htmlFor="discount-value">{type === "percent" ? "Percent off" : "Amount off"}</Label>
            <Input
              id="discount-value"
              inputMode="decimal"
              autoFocus
              placeholder={type === "percent" ? "e.g. 10" : "e.g. 50"}
              value={valueText}
              onChange={(e) => setValueText(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void submit())}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="discount-reason">Reason</Label>
          <Input
            id="discount-reason"
            placeholder="Why is this discount given?"
            maxLength={DISCOUNT_REASON_MAX}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void submit())}
          />
          <div className="flex flex-wrap gap-1.5">
            {QUICK_REASONS.map((quick) => (
              <button
                key={quick}
                type="button"
                onClick={() => setReason(quick)}
                className="rounded-full border px-2.5 py-1 text-xs hover:bg-muted"
              >
                {quick}
              </button>
            ))}
          </div>
        </div>

        {shown && (
          <p className="text-xs text-red-500" role="alert" data-testid="discount-error">
            {shown}
          </p>
        )}

        <div className="flex gap-2">
          <Button type="button" size="sm" onClick={() => void submit()} disabled={busy || disabled}>
            {busy ? "Checking..." : "Apply discount"}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  if (applied) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2" data-testid="discount-applied">
        <div className="min-w-0 text-sm">
          <p className="font-medium text-emerald-900">
            Discount {entered(applied)}: <span data-testid="discount-amount">− {money(amountOff)}</span>
          </p>
          <p className="truncate text-xs text-emerald-800">{applied.reason}</p>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={openForm} disabled={busy || disabled}>
            Edit
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => void onRemove()} disabled={busy || disabled}>
            Remove
          </Button>
        </div>
        {error && (
          <p className="w-full text-xs text-red-500" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" onClick={openForm} disabled={busy || disabled}>
        <Tag className="mr-1.5 size-3.5" aria-hidden />
        Add discount
      </Button>
      {!compact && (
        <span className="text-xs text-muted-foreground">
          {combined ? "Take something off the whole bill, with a reason." : "Take something off this bill, with a reason."}
        </span>
      )}
      {error && (
        <p className="w-full text-xs text-red-500" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
