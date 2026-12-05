"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { Button } from "@/components/ui/shadcn-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { abandonCheckout, canCombineTables, getCheckoutQuote, lookupCheckout, recordPayment } from "@/lib/actions/payment/actions";
import CombinedPaymentDialog from "@/components/order/CombinedPaymentDialog";
import DiscountControl from "@/components/order/DiscountControl";
import { useAuthProfile, useCan } from "@/components/AuthProvider";
import { attempt } from "@/lib/client/stale-build";
import { clearStoredCheckout, newRequestId, readStoredCheckout, writeStoredCheckout } from "@/lib/client/checkout-request";
import {
  BANK_OPTIONS,
  BankName,
  CheckoutDiscountDTO,
  OrderItemDetail,
  PaymentMode,
  RecordPaymentDTO,
  SplitStrategy,
} from "@/lib/types/order";
import {
  amountsFromPercentages,
  distributeByItem,
  distributeEqual,
  round2,
  toSelectedItems,
  type UniqueOrderItem,
} from "@/lib/utils/split-bill";
import { getPaymentQr } from "@/lib/actions/settings/actions";
import PaymentQr from "@/components/order/PaymentQr";
import toast from "react-hot-toast";

type ParticipantForm = {
  participant_id: string;
  person_index: number;
  phone_number: string;
  journal_number: string;
  bank_name: BankName | "";
  amount: number;
  percentage: number;
};

interface PaymentDialogProps {
  orderId: string;
  orderItems: OrderItemDetail[];
  totalAmount: number;
  onClose: () => void;
  onSuccess: (paymentId: string) => void;
}

const MIN_SPLIT_PARTICIPANTS = 2;

function createParticipant(index: number): ParticipantForm {
  const random = Math.random().toString(36).slice(2, 8);
  return {
    participant_id: `p-${Date.now().toString(36)}-${index + 1}-${random}`,
    person_index: index + 1,
    phone_number: "",
    journal_number: "",
    bank_name: "",
    amount: 0,
    percentage: 0,
  };
}

export default function PaymentDialog({
  orderId,
  orderItems,
  totalAmount,
  onClose,
  onSuccess,
}: PaymentDialogProps) {
  const [isPending, startTransition] = useTransition();
  const [paymentQr, setPaymentQr] = useState<string | null>(null);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>("pay_all");
  const [splitStrategy, setSplitStrategy] =
    useState<Exclude<SplitStrategy, "none">>("equal");
  const [participantCount, setParticipantCount] = useState(2);
  const [participantCountInput, setParticipantCountInput] = useState("2");
  const [participants, setParticipants] = useState<ParticipantForm[]>([
    createParticipant(0),
  ]);
  const [itemAllocations, setItemAllocations] = useState<
    Record<number, Record<string, number>>
  >({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  // The checkout contract (billing 3/5, #157): the server's quote with its fingerprint, and the id of this attempt.
  // "unresolved" = an earlier attempt of this order has no known outcome (a lost answer, or a reload): the owner must
  // check or abandon it before another confirm.
  const { profile } = useAuthProfile();
  const userId = profile?.id ?? null;
  const [quote, setQuote] = useState<{ fingerprint: string; total: number; discount: number } | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  // An occasional discount (billing 5/5, #159). The browser keeps only what was typed; the server works out the amount and
  // the new total (the quote above), and every figure below follows that total.
  const [discount, setDiscount] = useState<CheckoutDiscountDTO | null>(null);
  const [discountsAllowed, setDiscountsAllowed] = useState(false);
  const [discountBusy, setDiscountBusy] = useState(false);
  const [discountError, setDiscountError] = useState<string | null>(null);
  // What is to be paid: the bill as passed in, or the server's total once a discount is on it.
  const payableTotal = discount && quote ? quote.total : totalAmount;
  const [unresolved, setUnresolved] = useState<{ requestId: string; note: string } | null>(null);
  const [checking, setChecking] = useState(false);

  // Combined billing (#158): the "Combine tables" action exists only when the server switch is on and there is another
  // open table. Choosing it swaps this dialog for the combined one; the normal flow below stays as it was.
  const [canCombine, setCanCombine] = useState(false);
  const [combining, setCombining] = useState(false);

  const effectiveParticipantCount =
    paymentMode === "pay_all"
      ? 1
      : Math.max(participantCount, MIN_SPLIT_PARTICIPANTS);

  const uniqueItems = useMemo<UniqueOrderItem[]>(() => {
    const grouped = new Map<string, UniqueOrderItem>();
    orderItems.forEach((item) => {
      const key = `${item.menu_item_id}::${item.size_id}`;
      const quantity = Number(item.quantity || 0);
      const subtotal = round2(
        Number(item.subtotal || item.unit_price * quantity || 0),
      );
      if (!grouped.has(key)) {
        grouped.set(key, {
          item_key: key,
          menu_item_id: item.menu_item_id,
          size_id: item.size_id,
          item_name: item.item_name,
          size_name: item.size_name,
          unit_price: round2(Number(item.unit_price || 0)),
          quantity,
          subtotal,
        });
      } else {
        const existing = grouped.get(key)!;
        existing.quantity += quantity;
        existing.subtotal = round2(existing.subtotal + subtotal);
      }
    });
    return Array.from(grouped.values());
  }, [orderItems]);

  const quantityByItem = useMemo(() => {
    const map: Record<string, number> = {};
    uniqueItems.forEach((item) => {
      map[item.item_key] = item.quantity;
    });
    return map;
  }, [uniqueItems]);

  const orderSubtotal = useMemo(
    () =>
      round2(
        orderItems.reduce((sum, item) => sum + Number(item.subtotal || 0), 0),
      ),
    [orderItems],
  );

  const assignedByItem = useMemo(() => {
    const assigned: Record<string, number> = {};
    uniqueItems.forEach((item) => {
      assigned[item.item_key] = 0;
    });

    for (
      let personIdx = 0;
      personIdx < effectiveParticipantCount;
      personIdx += 1
    ) {
      const personMap = itemAllocations[personIdx] || {};
      uniqueItems.forEach((item) => {
        assigned[item.item_key] += Number(personMap[item.item_key] || 0);
      });
    }
    return assigned;
  }, [effectiveParticipantCount, itemAllocations, uniqueItems]);

  const remainingByItem = useMemo(() => {
    const remaining: Record<string, number> = {};
    uniqueItems.forEach((item) => {
      remaining[item.item_key] = Math.max(
        0,
        Number(item.quantity || 0) - Number(assignedByItem[item.item_key] || 0),
      );
    });
    return remaining;
  }, [assignedByItem, uniqueItems]);

  const unassignedTotalCount = useMemo(
    () =>
      uniqueItems.reduce(
        (sum, item) => sum + Number(remainingByItem[item.item_key] || 0),
        0,
      ),
    [remainingByItem, uniqueItems],
  );

  const byItemBaseAmounts = useMemo(() => {
    const base = Array.from({ length: effectiveParticipantCount }, () => 0);
    for (
      let personIdx = 0;
      personIdx < effectiveParticipantCount;
      personIdx += 1
    ) {
      const personMap = itemAllocations[personIdx] || {};
      uniqueItems.forEach((item) => {
        const qty = Number(personMap[item.item_key] || 0);
        base[personIdx] += qty * item.unit_price;
      });
    }
    return base.map((value) => round2(value));
  }, [effectiveParticipantCount, itemAllocations, uniqueItems]);

  const splitByItemAmounts = useMemo(
    () => distributeByItem(byItemBaseAmounts, orderSubtotal, payableTotal),
    [byItemBaseAmounts, orderSubtotal, payableTotal],
  );

  useEffect(() => {
    getPaymentQr().then((r) => setPaymentQr(r.data?.payload ?? null));
  }, []);

  // Combining is for the owner and restaurant admin (payment:combine, never delegable): anyone else is not even asked.
  const mayCombine = useCan("payment:combine");
  useEffect(() => {
    if (!mayCombine) return;
    let cancelled = false;
    // One cheap check; the full list of tables is only read when the owner opens the picker.
    attempt(() => canCombineTables(orderId)).then((called) => {
      // Any failure just leaves the action hidden: the normal payment never depends on it.
      if (!cancelled && called.ok && called.value.success) setCanCombine(called.value.available === true);
    });
    return () => {
      cancelled = true;
    };
  }, [orderId, mayCombine]);

  const loadQuote = async () => {
    setQuote(null);
    setQuoteError(null);
    const called = await attempt(() => getCheckoutQuote(orderId, discount));
    if (!called.ok) {
      setQuoteError("Could not read the bill from the server. Close this window and try again.");
      return;
    }
    const result = called.value;
    if (typeof result.discounts === "boolean") setDiscountsAllowed(result.discounts);
    if (result.success && result.quote) {
      setQuote({ fingerprint: result.quote.fingerprint, total: result.quote.total, discount: result.quote.discount });
    } else if (discount) {
      // The bill changed so that the discount no longer fits (or the switch went off): drop it and say why.
      setDiscount(null);
      setDiscountError(`The discount was removed: ${result.error ?? "it no longer fits this bill"}.`);
      const plain = await attempt(() => getCheckoutQuote(orderId));
      if (plain.ok && plain.value.success && plain.value.quote) {
        setQuote({ fingerprint: plain.value.quote.fingerprint, total: plain.value.quote.total, discount: plain.value.quote.discount });
      } else setQuoteError("Could not read the bill.");
    } else setQuoteError(result.error ?? "Could not read the bill.");
  };

  // Put a discount (or none) to the server and show its answer. The previous bill stays on screen until the answer
  // arrives, and stays if the server refuses (more than the bill, a table left with nothing to pay ...).
  const askDiscount = async (next: CheckoutDiscountDTO | null): Promise<boolean> => {
    setDiscountBusy(true);
    setDiscountError(null);
    const called = await attempt(() => getCheckoutQuote(orderId, next));
    setDiscountBusy(false);
    if (!called.ok) {
      setDiscountError("Could not reach the server. Try again.");
      return false;
    }
    const result = called.value;
    if (!result.success || !result.quote) {
      setDiscountError(result.error ?? "That discount could not be applied.");
      return false;
    }
    setDiscount(next);
    setQuote({ fingerprint: result.quote.fingerprint, total: result.quote.total, discount: result.quote.discount });
    setQuoteError(null);
    return true;
  };

  // Ask the server what became of an earlier attempt of this order (a lost answer, or the page was reloaded).
  const resolveStored = async (id: string): Promise<"done" | "none" | "unknown"> => {
    if (!userId) return "unknown";
    const called = await attempt(() => lookupCheckout(id));
    if (!called.ok || !called.value.success || !called.value.lookup) return "unknown";
    const lookup = called.value.lookup;
    if (lookup.state === "completed") {
      clearStoredCheckout(userId, orderId);
      toast.success("That payment was already recorded.");
      onSuccess(lookup.paymentId ?? "");
      return "done";
    }
    if (lookup.state === "cancelled") {
      clearStoredCheckout(userId, orderId);
      setUnresolved(null);
      return "done";
    }
    return "none";
  };

  useEffect(() => {
    void loadQuote();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  useEffect(() => {
    if (!userId) return;
    const stored = readStoredCheckout(userId, orderId);
    if (!stored) return;
    let cancelled = false;
    (async () => {
      const outcome = await resolveStored(stored.requestId);
      if (cancelled || outcome === "done") return;
      setUnresolved({
        requestId: stored.requestId,
        note:
          outcome === "none"
            ? "An earlier payment attempt for this bill was never confirmed, and the server has no record of it."
            : "An earlier payment attempt for this bill was never confirmed, and the server could not be reached to check it.",
      });
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, orderId]);

  const checkAgain = async () => {
    if (!unresolved) return;
    setChecking(true);
    const outcome = await resolveStored(unresolved.requestId);
    setChecking(false);
    if (outcome === "none") {
      // Nothing recorded for that id. Confirming again with it is safe (the same payment can only be taken once), so it
      // is released for another confirm.
      setUnresolved(null);
      toast("The server has no record of that attempt. You can confirm again.");
    } else if (outcome === "unknown") {
      toast.error("Could not reach the server. It is still unresolved.");
    }
  };

  // Abandon returns NO money. It only makes the server refuse that attempt from now on, so a late original charges nothing.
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
    if (result.ok && result.state === "completed") {
      clearStoredCheckout(userId, orderId);
      toast.success("That payment had gone through. Opening it.");
      onSuccess(result.paymentId ?? "");
      return;
    }
    clearStoredCheckout(userId, orderId);
    setUnresolved(null);
    toast.success("Abandoned. If money was already collected, record that same money here; do not collect it again.");
  };

  useEffect(() => {
    const target = effectiveParticipantCount;
    setParticipants((prev) => {
      const next = [...prev];
      if (next.length < target) {
        for (let i = next.length; i < target; i += 1)
          next.push(createParticipant(i));
      } else if (next.length > target) {
        next.splice(target);
      }
      return next.map((participant, index) => ({
        ...participant,
        person_index: index + 1,
      }));
    });
  }, [effectiveParticipantCount]);

  // Keep the text input synchronized when participant count is changed by logic.
  useEffect(() => {
    setParticipantCountInput(String(participantCount));
  }, [participantCount]);

  const commitParticipantCountInput = () => {
    const parsed = Number(participantCountInput);
    const clamped = Number.isFinite(parsed)
      ? Math.max(MIN_SPLIT_PARTICIPANTS, Math.floor(parsed))
      : MIN_SPLIT_PARTICIPANTS;
    setParticipantCount(clamped);
    setParticipantCountInput(String(clamped));
  };

  useEffect(() => {
    setItemAllocations((prev) => {
      const next: Record<number, Record<string, number>> = {};
      for (
        let personIdx = 0;
        personIdx < effectiveParticipantCount;
        personIdx += 1
      ) {
        const currentPerson = prev[personIdx] || {};
        const normalizedPerson: Record<string, number> = {};
        uniqueItems.forEach((item) => {
          normalizedPerson[item.item_key] = Number(
            currentPerson[item.item_key] || 0,
          );
        });
        next[personIdx] = normalizedPerson;
      }
      return next;
    });
  }, [effectiveParticipantCount, uniqueItems]);

  useEffect(() => {
    setParticipants((prev) => {
      const next = prev.map((participant) => ({ ...participant }));
      if (paymentMode === "pay_all") {
        if (next[0]) next[0].amount = round2(payableTotal);
      } else if (splitStrategy === "equal") {
        const amounts = distributeEqual(payableTotal, next.length);
        next.forEach((participant, index) => {
          participant.amount = amounts[index] ?? 0;
        });
      } else if (splitStrategy === "percentage") {
        const amounts = amountsFromPercentages(
          payableTotal,
          next.map((participant) => Number(participant.percentage || 0)),
        );
        next.forEach((participant, index) => {
          participant.amount = amounts[index] ?? 0;
        });
      } else {
        next.forEach((participant, index) => {
          participant.amount = splitByItemAmounts[index] ?? 0;
        });
      }
      return next;
    });
  }, [paymentMode, splitStrategy, splitByItemAmounts, payableTotal]);

  const setParticipantField = <K extends keyof ParticipantForm>(
    index: number,
    key: K,
    value: ParticipantForm[K],
  ) => {
    setParticipants((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [key]: value };
      if (key === "bank_name" && value === "Cash")
        next[index].journal_number = "";
      return next;
    });
  };

  const adjustItemQuantity = (
    personIndex: number,
    itemKey: string,
    delta: 1 | -1,
  ) => {
    setItemAllocations((prev) => {
      const currentForPerson = Number(prev[personIndex]?.[itemKey] || 0);
      const totalAssigned = Object.values(prev).reduce(
        (sum, personMap) => sum + Number(personMap[itemKey] || 0),
        0,
      );
      const itemTotal = Number(quantityByItem[itemKey] || 0);

      let nextForPerson = currentForPerson;
      if (delta === 1) {
        const remaining = itemTotal - totalAssigned;
        if (remaining <= 0) return prev;
        nextForPerson = currentForPerson + 1;
      } else {
        if (currentForPerson <= 0) return prev;
        nextForPerson = currentForPerson - 1;
      }

      return {
        ...prev,
        [personIndex]: {
          ...(prev[personIndex] || {}),
          [itemKey]: nextForPerson,
        },
      };
    });
  };

  const validate = () => {
    const e: Record<string, string> = {};

    participants.forEach((participant, index) => {
      if (participant.bank_name !== "Cash" && !participant.phone_number.trim())
        e[`participant-${index}-phone`] = "Phone number is required";
      if (!participant.bank_name)
        e[`participant-${index}-bank`] = "Payment method is required";
      if (
        participant.bank_name !== "Cash" &&
        !participant.journal_number.trim()
      ) {
        e[`participant-${index}-journal`] = "Journal number is required";
      }
      if (participant.amount <= 0)
        e[`participant-${index}-amount`] = "Amount must be greater than 0";
      if (
        paymentMode === "split_bill" &&
        splitStrategy === "percentage" &&
        participant.percentage < 0
      ) {
        e[`participant-${index}-percentage`] = "Percentage cannot be negative";
      }
    });

    const total = round2(
      participants.reduce(
        (sum, participant) => sum + Number(participant.amount || 0),
        0,
      ),
    );
    if (Math.abs(total - round2(payableTotal)) > 0.01) {
      e.total = "Split amounts must equal the order total";
    }

    if (paymentMode === "split_bill" && splitStrategy === "percentage") {
      const percentageTotal = round2(
        participants.reduce(
          (sum, participant) => sum + Number(participant.percentage || 0),
          0,
        ),
      );
      if (Math.abs(percentageTotal - 100) > 0.01)
        e.percentage_total = "All percentages together must equal 100";
    }

    if (
      paymentMode === "split_bill" &&
      splitStrategy === "by_item" &&
      unassignedTotalCount > 0
    ) {
      e.items = `Assign all items before confirming (${unassignedTotalCount} remaining)`;
    }

    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleConfirm = () => {
    if (!validate()) return;

    startTransition(async () => {
      const dto: RecordPaymentDTO = {
        order_id: orderId,
        payment_mode: paymentMode,
        split_strategy: paymentMode === "pay_all" ? "none" : splitStrategy,
        // Only what was typed: the server works out the amount, and the fingerprint covers it.
        ...(discount ? { discount } : {}),
        participants: participants.map((participant, index) => ({
          participant_id: participant.participant_id,
          person_index: index + 1,
          phone_number: participant.phone_number.trim(),
          bank_name: participant.bank_name as BankName,
          amount: round2(Number(participant.amount || 0)),
          ...(participant.bank_name === "Cash"
            ? {}
            : { journal_number: participant.journal_number.trim() }),
          ...(paymentMode === "split_bill" && splitStrategy === "percentage"
            ? { percentage: round2(Number(participant.percentage || 0)) }
            : {}),
          ...(paymentMode === "split_bill" && splitStrategy === "by_item"
            ? {
                selected_items: toSelectedItems(
                  uniqueItems,
                  itemAllocations[index] || {},
                ),
              }
            : {}),
        })),
      };

      // One id per attempt, kept in this browser (no payer details) until the outcome is known.
      const stored = readStoredCheckout(userId ?? "", orderId);
      const requestId = stored?.requestId ?? newRequestId();
      writeStoredCheckout(userId ?? "", { requestId, orderId, quoteFingerprint: quote?.fingerprint ?? "", startedAt: Date.now() });

      const called = await attempt(() => recordPayment({ ...dto, request_id: requestId, quote_fingerprint: quote?.fingerprint }));
      if (!called.ok) {
        if (called.stale) {
          // An old build: the server never heard of this action, so nothing was recorded and nothing is unresolved.
          clearStoredCheckout(userId ?? "", orderId);
          return;
        }
        // The answer was lost. The attempt may or may not have been recorded: ask the server before another confirm.
        setUnresolved({ requestId, note: "We did not get an answer for the payment you just confirmed. It may or may not have been recorded." });
        toast.error("We could not confirm the payment. Check what happened below before confirming again.");
        return;
      }
      const result = called.value;
      if (result.success) {
        clearStoredCheckout(userId ?? "", orderId);
        const paymentId = result.payment?.id ?? "";
        toast.success("Payment recorded!");
        onSuccess(paymentId);
      } else {
        toast.error(result.error ?? "Failed to record payment");
        // A definite refusal (a changed bill, an unserved dish, a waiting large order ...) ends this attempt: abandon its
        // id now, so a late copy of it can never charge, and the next confirm gets a new one. If Abandon cannot reach the
        // server the id stays, and the owner is asked to resolve it.
        if (result.code === "cancelled") {
          clearStoredCheckout(userId ?? "", orderId);
        } else {
          const gone = await attempt(() => abandonCheckout(requestId));
          if (gone.ok && gone.value.success && gone.value.result?.ok) {
            clearStoredCheckout(userId ?? "", orderId);
            if (gone.value.result.state === "completed") onSuccess(gone.value.result.paymentId ?? "");
          } else {
            setUnresolved({ requestId, note: "The payment was refused, but the server could not be reached to close that attempt." });
          }
        }
        if (result.code === "changed" || result.code === "different") await loadQuote();
      }
    });
  };

  // The bill on screen must be the bill the server quotes (one shared rounding rule, so they agree to the chhertum).
  // (With a discount on, the server's own total is what is paid; a changed bill is then caught at confirm, as the quote's
  // fingerprint covers the lines.)
  const billMismatch = quote !== null && !discount && Math.abs(quote.total - round2(totalAmount)) > 0.005;

  if (combining) {
    return (
      <CombinedPaymentDialog
        startOrderId={orderId}
        onBack={() => setCombining(false)}
        onClose={onClose}
        onSuccess={onSuccess}
      />
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !isPending && onClose()}>
      <DialogContent
        className="max-w-4xl max-h-[90vh] gap-0 overflow-y-auto p-0"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <div className="px-6 pt-6 pb-4 border-b">
          <DialogTitle className="text-base font-semibold">
            Record Payment
          </DialogTitle>
          <DialogDescription className="mt-0.5">
            Total:{" "}
            {discount && (
              <span className="mr-1.5 text-muted-foreground line-through" data-testid="total-before-discount">
                Nu. {totalAmount.toFixed(2)}
              </span>
            )}
            <span className="font-bold text-foreground" data-testid="payable-total">
              Nu. {payableTotal.toFixed(2)}
            </span>
          </DialogDescription>
        </div>

        <div className="px-6 py-4 space-y-4">
          <div className="space-y-2">
            <Label id="pay-type-label">Payment Type</Label>
            <div
              role="group"
              aria-labelledby="pay-type-label"
              className="grid grid-cols-2 gap-2"
            >
              <Button
                type="button"
                size="touch"
                variant={paymentMode === "pay_all" ? "default" : "outline"}
                onClick={() => setPaymentMode("pay_all")}
              >
                One Person Pays All
              </Button>
              <Button
                type="button"
                size="touch"
                variant={paymentMode === "split_bill" ? "default" : "outline"}
                onClick={() => setPaymentMode("split_bill")}
              >
                Split Bill
              </Button>
            </div>
            {discountsAllowed && (
              <div className="pt-1">
                <DiscountControl
                  applied={discount}
                  amountOff={quote?.discount ?? 0}
                  error={discountError}
                  busy={discountBusy}
                  disabled={isPending || checking || !!unresolved || !quote}
                  onApply={askDiscount}
                  onRemove={async () => void (await askDiscount(null))}
                />
              </div>
            )}
            {canCombine && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setCombining(true)}
                  disabled={isPending || checking || !!unresolved}
                >
                  Combine tables
                </Button>
                <span className="text-xs text-muted-foreground">Pay several tables in one payment, with one payer.</span>
              </div>
            )}
          </div>

          {paymentMode === "split_bill" && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="pay-persons">Number of Persons</Label>
                <Input
                  id="pay-persons"
                  type="number"
                  min={MIN_SPLIT_PARTICIPANTS}
                  step={1}
                  value={participantCountInput}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setParticipantCountInput(raw);

                    // Update live only when input is a valid number and already
                    // at/above minimum, so users can type naturally.
                    const parsed = Number(raw);
                    if (
                      Number.isFinite(parsed) &&
                      parsed >= MIN_SPLIT_PARTICIPANTS
                    ) {
                      setParticipantCount(Math.floor(parsed));
                    }
                  }}
                  onBlur={commitParticipantCountInput}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      commitParticipantCountInput();
                    }
                  }}
                  className="max-w-[200px]"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="pay-split-strategy">Split Strategy</Label>
                <Select
                  value={splitStrategy}
                  onValueChange={(value) =>
                    setSplitStrategy(value as Exclude<SplitStrategy, "none">)
                  }
                >
                  <SelectTrigger id="pay-split-strategy">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-white">
                    <SelectItem value="equal">Equal Split</SelectItem>
                    <SelectItem value="by_item">By Item</SelectItem>
                    <SelectItem value="percentage">Percentage</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </>
          )}

          {paymentMode === "split_bill" && splitStrategy === "by_item" && (
            <div className="sticky top-2 z-20 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
              <p className="text-xs font-semibold text-amber-900 mb-2">
                Remaining Items to Allocate ({unassignedTotalCount})
              </p>
              <div className="flex flex-wrap gap-1.5">
                {uniqueItems.map((item) => (
                  <span
                    key={item.item_key}
                    className={`rounded-full px-2.5 py-1 text-xs border ${
                      remainingByItem[item.item_key] > 0
                        ? "bg-white border-amber-300 text-amber-900"
                        : "bg-emerald-100 border-emerald-300 text-emerald-800"
                    }`}
                  >
                    {item.item_name}
                    {item.size_name !== "Regular" ? ` (${item.size_name})` : ""}
                    {" x "}
                    {remainingByItem[item.item_key]}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {participants.map((participant, index) => {
              const isCash = participant.bank_name === "Cash";
              return (
                <div
                  key={participant.participant_id}
                  className="rounded-lg border p-3 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-semibold">
                      {paymentMode === "pay_all"
                        ? "Payer"
                        : `Person ${index + 1}`}
                    </p>
                    <span className="text-xs font-medium rounded-full bg-emerald-50 text-emerald-700 px-2 py-0.5">
                      Nu. {Number(participant.amount || 0).toFixed(2)}
                    </span>
                  </div>

                  {paymentMode === "split_bill" &&
                    splitStrategy === "by_item" && (
                      <div
                        role="group"
                        aria-labelledby={`pay-${index}-items-label`}
                        className="space-y-2"
                      >
                        <Label id={`pay-${index}-items-label`}>Items</Label>
                        {uniqueItems.map((item) => {
                          const personQty = Number(
                            itemAllocations[index]?.[item.item_key] || 0,
                          );
                          const remainingIfNotOwned =
                            Number(remainingByItem[item.item_key] || 0) +
                            personQty;
                          const canAdd = remainingIfNotOwned > personQty;
                          return (
                            <div
                              key={`${participant.participant_id}-${item.item_key}`}
                              className="rounded-md border px-2 py-1.5 flex items-center justify-between"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-medium truncate">
                                  {item.item_name}
                                  {item.size_name !== "Regular"
                                    ? ` (${item.size_name})`
                                    : ""}
                                </p>
                                <p className="text-[11px] text-muted-foreground">
                                  Nu. {item.unit_price.toFixed(2)} each
                                </p>
                              </div>
                              <div className="flex items-center gap-1">
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="h-7 w-7 p-0"
                                  onClick={() =>
                                    adjustItemQuantity(index, item.item_key, -1)
                                  }
                                  disabled={personQty <= 0}
                                >
                                  -
                                </Button>
                                <span className="w-6 text-center text-sm tabular-nums">
                                  {personQty}
                                </span>
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="h-7 w-7 p-0"
                                  onClick={() =>
                                    adjustItemQuantity(index, item.item_key, 1)
                                  }
                                  disabled={!canAdd}
                                >
                                  +
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                  {paymentMode === "split_bill" &&
                    splitStrategy === "percentage" && (
                      <div className="space-y-1.5">
                        <Label htmlFor={`pay-${index}-percentage`}>Percentage</Label>
                        <Input
                          id={`pay-${index}-percentage`}
                          type="number"
                          min={0}
                          max={100}
                          step={0.01}
                          value={participant.percentage}
                          onChange={(e) =>
                            setParticipantField(
                              index,
                              "percentage",
                              Number(e.target.value || 0),
                            )
                          }
                          className={
                            errors[`participant-${index}-percentage`]
                              ? "border-red-500"
                              : ""
                          }
                        />
                        {errors[`participant-${index}-percentage`] && (
                          <p className="text-xs text-red-500">
                            {errors[`participant-${index}-percentage`]}
                          </p>
                        )}
                      </div>
                    )}

                  <div className="space-y-1.5">
                    <Label htmlFor={`pay-${index}-phone`}>Customer Phone Number</Label>
                    <Input
                      id={`pay-${index}-phone`}
                      type="tel"
                      placeholder="e.g. 17xxxxxx"
                      value={participant.phone_number}
                      onChange={(e) =>
                        setParticipantField(
                          index,
                          "phone_number",
                          e.target.value,
                        )
                      }
                      className={
                        errors[`participant-${index}-phone`]
                          ? "border-red-500"
                          : ""
                      }
                    />
                    {errors[`participant-${index}-phone`] && (
                      <p className="text-xs text-red-500">
                        {errors[`participant-${index}-phone`]}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor={`pay-${index}-method`}>Payment Method</Label>
                    <Select
                      value={participant.bank_name}
                      onValueChange={(value) =>
                        setParticipantField(
                          index,
                          "bank_name",
                          value as BankName,
                        )
                      }
                    >
                      <SelectTrigger
                        id={`pay-${index}-method`}
                        className={
                          errors[`participant-${index}-bank`]
                            ? "border-red-500"
                            : ""
                        }
                      >
                        <SelectValue placeholder="Select method..." />
                      </SelectTrigger>
                      <SelectContent className="bg-white">
                        {BANK_OPTIONS.map((bank) => (
                          <SelectItem key={bank} value={bank}>
                            {bank}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {errors[`participant-${index}-bank`] && (
                      <p className="text-xs text-red-500">
                        {errors[`participant-${index}-bank`]}
                      </p>
                    )}
                  </div>

                  {!isCash && paymentQr && (
                    <PaymentQr
                      payload={paymentQr}
                      amount={participant.amount}
                    />
                  )}

                  {!isCash && (
                    <div className="space-y-1.5">
                      <Label htmlFor={`pay-${index}-journal`}>Transaction / Journal Number</Label>
                      <Input
                        id={`pay-${index}-journal`}
                        placeholder="e.g. TXN123456"
                        value={participant.journal_number}
                        onChange={(e) =>
                          setParticipantField(
                            index,
                            "journal_number",
                            e.target.value,
                          )
                        }
                        className={
                          errors[`participant-${index}-journal`]
                            ? "border-red-500"
                            : ""
                        }
                      />
                      {errors[`participant-${index}-journal`] && (
                        <p className="text-xs text-red-500">
                          {errors[`participant-${index}-journal`]}
                        </p>
                      )}
                    </div>
                  )}

                  {errors[`participant-${index}-amount`] && (
                    <p className="text-xs text-red-500">
                      {errors[`participant-${index}-amount`]}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          {errors.items && (
            <p className="text-xs text-red-500">{errors.items}</p>
          )}
          {errors.percentage_total && (
            <p className="text-xs text-red-500">{errors.percentage_total}</p>
          )}
          {errors.total && (
            <p className="text-xs text-red-500">{errors.total}</p>
          )}
          {quoteError && <p className="text-xs text-red-500">{quoteError}</p>}
          {billMismatch && (
            <p className="text-xs text-red-500">
              The bill changed (it is now Nu. {quote?.total.toFixed(2)}). Close this window and open the bill again.
            </p>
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
          <Button
            size="touch"
            variant="outline"
            className="flex-1"
            onClick={onClose}
            disabled={isPending}
          >
            Cancel
          </Button>
          <Button
            size="touch"
            className="flex-1"
            onClick={handleConfirm}
            disabled={isPending || !quote || !userId || !!unresolved || checking || billMismatch}
          >
            {isPending ? "Processing..." : "Confirm Payment"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
