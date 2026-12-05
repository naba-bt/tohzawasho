"use client";

// Paying several tables in ONE payment (billing 4/5, issue #158). Opened from the payment dialog's "Combine tables".
// A checkout action, not a table merge: every table keeps its own bill. One payer pays the combined total, so splitting a
// bill is not offered here (pay that table on its own for that).
//
// The server decides everything that matters: which tables can be added (open, served, no waiting large order), what each
// table costs (its own rates, each rounded on its own) and the combined total. This screen shows that review, keeps one
// request id per attempt (the same contract as the single-table payment, #157) and asks the server before another confirm
// when an answer was lost. If any table fails a check the server pays nothing.

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/shadcn-button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  abandonCheckout,
  getCombineOptions,
  getCombinedReview,
  lookupCheckout,
  recordCombined,
  type CombinedReview,
} from "@/lib/actions/payment/actions";
import type { CombinedTableView } from "@/lib/orders/combined-payment";
import { useAuthProfile } from "@/components/AuthProvider";
import { attempt } from "@/lib/client/stale-build";
import { clearStoredCheckout, newRequestId, readStoredCheckout, writeStoredCheckout } from "@/lib/client/checkout-request";
import { BANK_OPTIONS, type BankName, type CheckoutDiscountDTO, type RecordCombinedPaymentDTO } from "@/lib/types/order";
import { getPaymentQr } from "@/lib/actions/settings/actions";
import PaymentQr from "@/components/order/PaymentQr";
import DiscountControl from "@/components/order/DiscountControl";
import toast from "react-hot-toast";

const MAX_TABLES = 10;
const money = (value: number) => `Nu. ${value.toFixed(2)}`;
const rate = (value: number) => `${Number(value.toFixed(2))}%`;

interface CombinedPaymentDialogProps {
  /** The table the owner started from. It always stays in the payment. */
  startOrderId: string;
  /** Back to the single-table payment of the starting table. */
  onBack: () => void;
  onClose: () => void;
  onSuccess: (paymentId: string) => void;
}

export default function CombinedPaymentDialog({ startOrderId, onBack, onClose, onSuccess }: CombinedPaymentDialogProps) {
  const [isPending, startTransition] = useTransition();
  const { profile } = useAuthProfile();
  const userId = profile?.id ?? null;

  const [options, setOptions] = useState<CombinedTableView[] | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [review, setReview] = useState<CombinedReview | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);

  // What the owner typed for a discount over the whole bill (#159), kept in a ref too so a reload of the review sends it.
  const [discount, setDiscount] = useState<CheckoutDiscountDTO | null>(null);
  const discountRef = useRef<CheckoutDiscountDTO | null>(null);
  const [discountBusy, setDiscountBusy] = useState(false);
  const [discountError, setDiscountError] = useState<string | null>(null);

  const [phone, setPhone] = useState("");
  const [bank, setBank] = useState<BankName | "">("");
  const [journal, setJournal] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [paymentQr, setPaymentQr] = useState<string | null>(null);

  const [unresolved, setUnresolved] = useState<{ requestId: string; note: string } | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    getPaymentQr().then((r) => setPaymentQr(r.data?.payload ?? null));
  }, []);

  const loadOptions = useCallback(async () => {
    setOptionsError(null);
    const called = await attempt(() => getCombineOptions(startOrderId));
    if (!called.ok || !called.value.success) {
      setOptionsError(called.ok ? (called.value.error ?? "Could not read the other tables.") : "Could not read the other tables from the server.");
      setOptions([]);
      return;
    }
    setOptions(called.value.tables ?? []);
  }, [startOrderId]);

  useEffect(() => {
    void loadOptions();
  }, [loadOptions]);

  // The review of the chosen tables, read from the server every time the choice changes. A discount (#159), when one is
  // on, goes along: the server divides it between the tables and sends back each table's share and the new total.
  const loadReview = useCallback(async (others: string[]) => {
    if (others.length === 0) {
      setReview(null);
      setReviewError(null);
      return;
    }
    setReviewing(true);
    setReviewError(null);
    const ids = [startOrderId, ...others];
    let called = await attempt(() => getCombinedReview(ids, discountRef.current));
    if (discountRef.current && called.ok && !called.value.success) {
      // The tables changed so that the discount no longer fits (or the switch went off): drop it, say why, show the plain bill.
      setDiscountError(`The discount was removed: ${called.value.error ?? "it no longer fits these bills"}.`);
      discountRef.current = null;
      setDiscount(null);
      called = await attempt(() => getCombinedReview(ids, null));
    }
    setReviewing(false);
    if (!called.ok || !called.value.success || !called.value.review) {
      setReview(null);
      setReviewError(called.ok ? (called.value.error ?? "Could not read the bills.") : "Could not read the bills from the server.");
      return;
    }
    setReview(called.value.review);
  }, [startOrderId]);

  // Put a discount (or none) over the whole combined bill to the server and show its answer. The review on screen stays
  // until the answer arrives, and stays if the server refuses (more than the bill, one table left with nothing to pay ...).
  const askDiscount = async (next: CheckoutDiscountDTO | null): Promise<boolean> => {
    setDiscountBusy(true);
    setDiscountError(null);
    const called = await attempt(() => getCombinedReview([startOrderId, ...selected], next));
    setDiscountBusy(false);
    if (!called.ok) {
      setDiscountError("Could not reach the server. Try again.");
      return false;
    }
    if (!called.value.success || !called.value.review) {
      setDiscountError(called.value.error ?? "That discount could not be applied.");
      return false;
    }
    discountRef.current = next;
    setDiscount(next);
    setReview(called.value.review);
    return true;
  };

  useEffect(() => {
    void loadReview(selected);
  }, [selected, loadReview]);

  const toggle = (orderId: string) =>
    setSelected((current) => {
      if (current.includes(orderId)) return current.filter((id) => id !== orderId);
      return current.length + 1 >= MAX_TABLES ? current : [...current, orderId];
    });

  const isCash = bank === "Cash";
  const everyTableReady = review !== null && review.tables.length === selected.length + 1 && review.tables.every((t) => t.ready);
  const firstProblem = review?.tables.find((t) => !t.ready) ?? null;

  const validate = () => {
    const e: Record<string, string> = {};
    if (!bank) e.bank = "Payment method is required";
    if (bank && !isCash && !phone.trim()) e.phone = "Phone number is required";
    if (bank && !isCash && !journal.trim()) e.journal = "Journal number is required";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  // Ask the server what became of an earlier attempt (a lost answer): completed -> open its receipt.
  const resolveStored = async (id: string): Promise<"done" | "none" | "unknown"> => {
    if (!userId) return "unknown";
    const called = await attempt(() => lookupCheckout(id));
    if (!called.ok || !called.value.success || !called.value.lookup) return "unknown";
    const lookup = called.value.lookup;
    if (lookup.state === "completed") {
      clearStoredCheckout(userId, startOrderId);
      toast.success("That payment was already recorded.");
      onSuccess(lookup.paymentId ?? "");
      return "done";
    }
    if (lookup.state === "cancelled") {
      clearStoredCheckout(userId, startOrderId);
      setUnresolved(null);
      return "done";
    }
    return "none";
  };

  const checkAgain = async () => {
    if (!unresolved) return;
    setChecking(true);
    const outcome = await resolveStored(unresolved.requestId);
    setChecking(false);
    if (outcome === "none") {
      setUnresolved(null);
      toast("The server has no record of that attempt. You can confirm again.");
    } else if (outcome === "unknown") {
      toast.error("Could not reach the server. It is still unresolved.");
    }
  };

  const abandonUnresolved = async () => {
    if (!unresolved || !userId) return;
    setChecking(true);
    const called = await attempt(() => abandonCheckout(unresolved.requestId));
    setChecking(false);
    if (!called.ok || !called.value.success || !called.value.result) {
      toast.error("Could not reach the server. The attempt is still unresolved.");
      return;
    }
    const result = called.value.result;
    clearStoredCheckout(userId, startOrderId);
    if (result.ok && result.state === "completed") {
      toast.success("That payment had gone through. Opening it.");
      onSuccess(result.paymentId ?? "");
      return;
    }
    setUnresolved(null);
    toast.success("Abandoned. If money was already collected, record that same money here; do not collect it again.");
  };

  const handleConfirm = () => {
    if (!review || !everyTableReady || !validate()) return;
    const reviewed = review;
    startTransition(async () => {
      const dto: RecordCombinedPaymentDTO = {
        order_ids: [startOrderId, ...selected],
        // Only what was typed: the server divides it between the tables and the fingerprint covers it.
        ...(discount ? { discount } : {}),
        participants: [
          {
            participant_id: `p-${Date.now().toString(36)}-1`,
            person_index: 1,
            phone_number: phone.trim(),
            bank_name: bank as BankName,
            amount: reviewed.total,
            ...(isCash ? {} : { journal_number: journal.trim() }),
          },
        ],
      };

      const stored = readStoredCheckout(userId ?? "", startOrderId);
      const requestId = stored?.requestId ?? newRequestId();
      writeStoredCheckout(userId ?? "", { requestId, orderId: startOrderId, quoteFingerprint: reviewed.fingerprint, startedAt: Date.now() });

      const called = await attempt(() => recordCombined({ ...dto, request_id: requestId, quote_fingerprint: reviewed.fingerprint }));
      if (!called.ok) {
        if (called.stale) {
          clearStoredCheckout(userId ?? "", startOrderId);
          return;
        }
        setUnresolved({ requestId, note: "We did not get an answer for the payment you just confirmed. It may or may not have been recorded." });
        toast.error("We could not confirm the payment. Check what happened below before confirming again.");
        return;
      }
      const result = called.value;
      if (result.success) {
        clearStoredCheckout(userId ?? "", startOrderId);
        toast.success("Payment recorded!");
        onSuccess(result.paymentId ?? "");
        return;
      }
      toast.error(result.error ?? "Failed to record the payment");
      // A definite refusal ends this attempt: abandon its id so a late copy can never charge.
      if (result.code === "cancelled") {
        clearStoredCheckout(userId ?? "", startOrderId);
      } else {
        const gone = await attempt(() => abandonCheckout(requestId));
        if (gone.ok && gone.value.success && gone.value.result?.ok) {
          clearStoredCheckout(userId ?? "", startOrderId);
          if (gone.value.result.state === "completed") onSuccess(gone.value.result.paymentId ?? "");
        } else {
          setUnresolved({ requestId, note: "The payment was refused, but the server could not be reached to close that attempt." });
        }
      }
      if (result.code !== "disabled") {
        await loadOptions();
        await loadReview(selected);
      }
    });
  };

  const startTable = useMemo(() => review?.tables.find((t) => t.order_id === startOrderId) ?? null, [review, startOrderId]);
  const chosenTables = useMemo(() => review?.tables.filter((t) => t.order_id !== startOrderId) ?? [], [review, startOrderId]);

  const tableCard = (table: CombinedTableView, removable: boolean) => (
    <div key={table.order_id} className="rounded-md border p-3 space-y-2" data-testid={`combined-table-${table.table_number}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold">Table {table.table_number}</p>
          {!table.ready && table.reason && <p className="text-xs text-red-600">{table.reason}</p>}
        </div>
        {removable ? (
          <Button type="button" variant="outline" size="sm" onClick={() => toggle(table.order_id)} disabled={isPending} aria-label={`Remove table ${table.table_number}`}>
            Remove
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">Started here</span>
        )}
      </div>
      <ul className="text-sm space-y-0.5">
        {table.lines.map((line, i) => (
          <li key={i} className="flex justify-between gap-2">
            <span>
              {line.quantity} × {line.item_name}
              {line.size_name && line.size_name !== "Regular" ? ` (${line.size_name})` : ""}
            </span>
            <span className="tabular-nums">{money(line.unit_price * line.quantity)}</span>
          </li>
        ))}
      </ul>
      <dl className="text-xs text-muted-foreground space-y-0.5 border-t pt-2">
        <div className="flex justify-between"><dt>Subtotal</dt><dd className="tabular-nums">{money(table.subtotal)}</dd></div>
        {table.discount > 0 && <div className="flex justify-between text-emerald-700"><dt>Discount share</dt><dd className="tabular-nums">− {money(table.discount)}</dd></div>}
        {table.gst_rate > 0 && <div className="flex justify-between"><dt>GST ({rate(table.gst_rate)})</dt><dd className="tabular-nums">{money(table.gst)}</dd></div>}
        {table.service_charge_rate > 0 && <div className="flex justify-between"><dt>Service charge ({rate(table.service_charge_rate)})</dt><dd className="tabular-nums">{money(table.service_charge)}</dd></div>}
      </dl>
      <div className="flex justify-between text-sm font-semibold">
        <span>Amount due</span>
        <span className="tabular-nums">{money(table.total)}</span>
      </div>
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && !isPending && onClose()}>
      <DialogContent className="max-w-3xl max-h-[90vh] gap-0 overflow-y-auto p-0" onInteractOutside={(e) => e.preventDefault()}>
        <div className="px-6 pt-6 pb-4 border-b">
          <DialogTitle className="text-base font-semibold">Combine tables into one payment</DialogTitle>
          <DialogDescription className="mt-0.5">
            One person pays the total of every table you choose. Each table keeps its own bill and history. To split a
            bill between people, pay that table on its own.
          </DialogDescription>
        </div>

        <div className="px-6 py-4 space-y-4">
          <section aria-labelledby="combine-pick" className="space-y-2">
            <h3 id="combine-pick" className="text-sm font-semibold">Add tables</h3>
            {options === null && <p className="text-sm text-muted-foreground">Loading the other tables...</p>}
            {optionsError && <p className="text-xs text-red-500">{optionsError}</p>}
            {options !== null && options.length === 0 && !optionsError && (
              <p className="text-sm text-muted-foreground">There are no other open tables to add.</p>
            )}
            <ul className="grid gap-2 sm:grid-cols-2">
              {options?.map((option) => {
                const checked = selected.includes(option.order_id);
                const full = !checked && selected.length + 1 >= MAX_TABLES;
                const disabled = !option.ready || full || isPending;
                return (
                  <li key={option.order_id}>
                    <label className={`flex cursor-pointer items-start gap-2 rounded-md border p-2 text-sm ${disabled && !checked ? "opacity-60" : ""}`}>
                      <input
                        type="checkbox"
                        className="mt-1 size-4"
                        checked={checked}
                        disabled={disabled && !checked}
                        onChange={() => toggle(option.order_id)}
                        aria-label={`Add table ${option.table_number}`}
                      />
                      <span className="flex-1">
                        <span className="flex justify-between gap-2">
                          <span className="font-medium">Table {option.table_number}</span>
                          <span className="tabular-nums">{money(option.total)}</span>
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {option.ready
                            ? (() => {
                                const count = option.lines.reduce((n, l) => n + l.quantity, 0);
                                return `${count} ${count === 1 ? "item" : "items"} served`;
                              })()
                            : option.reason}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            {selected.length + 1 >= MAX_TABLES && <p className="text-xs text-muted-foreground">At most {MAX_TABLES} tables can be paid together.</p>}
          </section>

          {reviewing && <p className="text-sm text-muted-foreground">Reading the bills...</p>}
          {reviewError && <p className="text-xs text-red-500" role="alert">{reviewError}</p>}

          {review && startTable && (
            <section aria-labelledby="combine-review" className="space-y-2">
              <h3 id="combine-review" className="text-sm font-semibold">Review</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {tableCard(startTable, false)}
                {chosenTables.map((table) => tableCard(table, true))}
              </div>
              {review.discounts && (
                <DiscountControl
                  combined
                  applied={discount}
                  amountOff={review.discount}
                  error={discountError}
                  busy={discountBusy}
                  disabled={isPending || checking || !!unresolved || reviewing}
                  onApply={askDiscount}
                  onRemove={async () => void (await askDiscount(null))}
                />
              )}
              <div className="rounded-md bg-muted p-3 flex items-center justify-between">
                <span className="font-semibold">Combined total ({review.tables.length} tables)</span>
                <span className="text-lg font-bold tabular-nums" data-testid="combined-total">{money(review.total)}</span>
              </div>
              {firstProblem && (
                <p className="text-xs text-red-500" role="alert">{firstProblem.reason}. Remove that table or fix it first.</p>
              )}
            </section>
          )}

          {review && (
            <section aria-labelledby="combine-payer" className="space-y-3">
              <h3 id="combine-payer" className="text-sm font-semibold">Who is paying</h3>
              <div className="space-y-1.5">
                <Label htmlFor="combined-phone">Customer Phone Number</Label>
                <Input id="combined-phone" type="tel" placeholder="e.g. 17xxxxxx" value={phone} onChange={(e) => setPhone(e.target.value)} className={errors.phone ? "border-red-500" : ""} />
                {errors.phone && <p className="text-xs text-red-500">{errors.phone}</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="combined-method">Payment Method</Label>
                <Select value={bank} onValueChange={(value) => setBank(value as BankName)}>
                  <SelectTrigger id="combined-method" className={errors.bank ? "border-red-500" : ""}>
                    <SelectValue placeholder="Select method..." />
                  </SelectTrigger>
                  <SelectContent className="bg-white">
                    {BANK_OPTIONS.map((option) => (
                      <SelectItem key={option} value={option}>{option}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.bank && <p className="text-xs text-red-500">{errors.bank}</p>}
              </div>
              {bank && !isCash && paymentQr && <PaymentQr payload={paymentQr} amount={review.total} />}
              {bank && !isCash && (
                <div className="space-y-1.5">
                  <Label htmlFor="combined-journal">Transaction / Journal Number</Label>
                  <Input id="combined-journal" placeholder="e.g. TXN123456" value={journal} onChange={(e) => setJournal(e.target.value)} className={errors.journal ? "border-red-500" : ""} />
                  {errors.journal && <p className="text-xs text-red-500">{errors.journal}</p>}
                </div>
              )}
            </section>
          )}

          {unresolved && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 space-y-2" role="alert">
              <p>{unresolved.note}</p>
              <p className="text-xs">
                Check what happened first. Abandoning returns no money: if money was already collected, record that same
                money in the new payment. Do not collect it again.
              </p>
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="sm" onClick={checkAgain} disabled={checking || isPending}>
                  {checking ? "Checking..." : "Check what happened"}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={abandonUnresolved} disabled={checking || isPending}>
                  Abandon that attempt
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="px-6 pb-6 flex gap-3">
          <Button variant="outline" className="flex-1" onClick={onBack} disabled={isPending}>
            Back to this table
          </Button>
          <Button
            className="flex-1"
            onClick={handleConfirm}
            disabled={isPending || !review || reviewing || !everyTableReady || !userId || !!unresolved || checking}
          >
            {isPending ? "Processing..." : review ? `Confirm ${money(review.total)}` : "Confirm Payment"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
