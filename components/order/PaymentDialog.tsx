"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { Button } from "@/components/ui/shadcn-button";
import { Check, Layers, Minus, Plus } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
const MAX_SPLIT_PARTICIPANTS = 20;

/**
 * What a payer still needs, in a few words, or null when they are ready: an amount to pay, a method and, for a bank,
 * the journal number and phone.
 */
function pendingStep(participant: ParticipantForm, strategy: Exclude<SplitStrategy, "none">, splitting: boolean): string | null {
  if (!(participant.amount > 0)) {
    if (!splitting) return "Nothing to pay";
    return strategy === "by_item" ? "Pick their items" : strategy === "percentage" ? "Set their share" : "Nothing to pay";
  }
  if (!participant.bank_name) return "Choose how they pay";
  if (participant.bank_name === "Cash") return null;
  if (!participant.journal_number.trim()) return "Add the journal number";
  if (!participant.phone_number.trim()) return "Add the phone number";
  return null;
}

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
  // Which person's details are open in a split (a single payer is always open).
  const [openPerson, setOpenPerson] = useState(0);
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

  // The shares typed so far; the amounts below are worked out from them, so they must be worked out again when one changes.
  const percentageKey = participants.map((participant) => Number(participant.percentage || 0)).join("|");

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
  }, [paymentMode, splitStrategy, splitByItemAmounts, payableTotal, percentageKey]);

  const setParticipantField = <K extends keyof ParticipantForm>(
    index: number,
    key: K,
    value: ParticipantForm[K],
  ) => {
    // A field that is being fixed stops showing its old error at once, instead of waiting for the next Confirm.
    const errorNames: Record<string, string> = {
      phone_number: "phone",
      journal_number: "journal",
      bank_name: "bank",
      percentage: "percentage",
    };
    const errorName = errorNames[key as string];
    if (errorName) {
      setErrors((prev) => {
        const field = `participant-${index}-${errorName}`;
        if (!(field in prev)) return prev;
        const rest = { ...prev };
        delete rest[field];
        return rest;
      });
    }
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
      // No method yet: only that is asked for. The phone and journal fields appear once a bank is chosen.
      if (!participant.bank_name)
        e[`participant-${index}-bank`] = "Payment method is required";
      if (participant.bank_name && participant.bank_name !== "Cash") {
        if (!participant.phone_number.trim())
          e[`participant-${index}-phone`] = "Phone number is required";
        if (!participant.journal_number.trim())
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
    // Open the first person who still needs something, so the missing field is on screen.
    const firstBad = Object.keys(e)
      .map((key) => /^participant-(\d+)-/.exec(key))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => Number(m[1]))
      .sort((a, b) => a - b)[0];
    if (firstBad !== undefined) setOpenPerson(firstBad);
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

  const splitting = paymentMode === "split_bill";
  const activeIndex = Math.min(openPerson, Math.max(participants.length - 1, 0));
  const pendingOf = (participant: ParticipantForm) => pendingStep(participant, splitStrategy, splitting);
  const readyCount = participants.filter((participant) => pendingOf(participant) === null).length;
  const percentTotal = round2(
    participants.reduce((sum, participant) => sum + Number(participant.percentage || 0), 0),
  );

  // Everything one payer fills in: what they pay with, then (for a bank) the QR, journal number and phone.
  const renderDetails = (participant: ParticipantForm, index: number) => {
    const isCash = participant.bank_name === "Cash";
    const chosen = participant.bank_name !== "";
    const methodError = errors[`participant-${index}-bank`];
    const phoneError = errors[`participant-${index}-phone`];
    const journalError = errors[`participant-${index}-journal`];

    const phoneField = (
      <div className="space-y-1.5">
        <Label htmlFor={`pay-${index}-phone`}>
          Phone number{isCash && <span className="font-normal text-muted-foreground"> (optional)</span>}
        </Label>
        <Input
          id={`pay-${index}-phone`}
          type="tel"
          placeholder="17xxxxxx"
          value={participant.phone_number}
          onChange={(e) => setParticipantField(index, "phone_number", e.target.value)}
          className={phoneError ? "border-red-500" : ""}
        />
        {phoneError && <p className="text-xs text-red-500">{phoneError}</p>}
      </div>
    );

    return (
      <div className="space-y-4">
        {splitting && splitStrategy === "by_item" && (
          <div role="group" aria-labelledby={`pay-${index}-items-label`} className="space-y-2">
            <Label id={`pay-${index}-items-label`}>What did they have?</Label>
            {uniqueItems.map((item) => {
              const personQty = Number(itemAllocations[index]?.[item.item_key] || 0);
              const itemsLeft = Number(remainingByItem[item.item_key] || 0);
              const canAdd = itemsLeft > 0;
              return (
                <div
                  key={`${participant.participant_id}-${item.item_key}`}
                  className="flex items-center justify-between rounded-lg border px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {item.item_name}
                      {item.size_name !== "Regular" ? ` (${item.size_name})` : ""}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Nu. {item.unit_price.toFixed(2)} each
                      {" · "}
                      <span className={itemsLeft > 0 ? "font-medium text-amber-700" : "text-emerald-700"}>
                        {itemsLeft > 0 ? `${itemsLeft} left to give` : "all given out"}
                      </span>
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      className="h-8 w-8 p-0"
                      aria-label={`One less ${item.item_name}`}
                      onClick={() => adjustItemQuantity(index, item.item_key, -1)}
                      disabled={personQty <= 0}
                    >
                      <Minus className="size-3.5" aria-hidden />
                    </Button>
                    <span className="w-6 text-center text-sm tabular-nums">{personQty}</span>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-8 w-8 p-0"
                      aria-label={`One more ${item.item_name}`}
                      onClick={() => adjustItemQuantity(index, item.item_key, 1)}
                      disabled={!canAdd}
                    >
                      <Plus className="size-3.5" aria-hidden />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {splitting && splitStrategy === "percentage" && (
          <div className="space-y-1.5">
            <Label htmlFor={`pay-${index}-percentage`}>Share of the bill (%)</Label>
            <Input
              id={`pay-${index}-percentage`}
              type="number"
              min={0}
              max={100}
              step={0.01}
              value={participant.percentage}
              onChange={(e) => setParticipantField(index, "percentage", Number(e.target.value || 0))}
              className={`max-w-[160px] ${errors[`participant-${index}-percentage`] ? "border-red-500" : ""}`}
            />
            {errors[`participant-${index}-percentage`] && (
              <p className="text-xs text-red-500">{errors[`participant-${index}-percentage`]}</p>
            )}
          </div>
        )}

        <div className="space-y-2">
          <Label id={`pay-${index}-method-label`}>How are they paying?</Label>
          <div
            id={`pay-${index}-method`}
            role="group"
            aria-labelledby={`pay-${index}-method-label`}
            className="grid grid-cols-2 gap-2 sm:grid-cols-4"
          >
            {BANK_OPTIONS.map((bank) => {
              const selected = participant.bank_name === bank;
              return (
                <button
                  key={bank}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setParticipantField(index, "bank_name", bank)}
                  className={`min-h-11 rounded-lg border px-2 text-sm transition-colors ${
                    selected
                      ? "border-2 border-primary bg-primary/10 font-medium text-primary"
                      : methodError
                        ? "border-red-300 hover:bg-muted"
                        : "hover:bg-muted"
                  }`}
                >
                  {bank}
                </button>
              );
            })}
          </div>
          {methodError && <p className="text-xs text-red-500">{methodError}</p>}
        </div>

        {chosen && isCash && phoneField}

        {chosen && !isCash && (
          <div className={`grid items-start gap-4 ${paymentQr ? "sm:grid-cols-[auto_minmax(0,1fr)]" : ""}`}>
            {paymentQr && <PaymentQr payload={paymentQr} amount={participant.amount} compact />}
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor={`pay-${index}-journal`}>Journal number</Label>
                <Input
                  id={`pay-${index}-journal`}
                  placeholder="TXN123456"
                  value={participant.journal_number}
                  onChange={(e) => setParticipantField(index, "journal_number", e.target.value)}
                  className={journalError ? "border-red-500" : ""}
                />
                {journalError && <p className="text-xs text-red-500">{journalError}</p>}
              </div>
              {phoneField}
            </div>
          </div>
        )}

        {errors[`participant-${index}-amount`] && (
          <p className="text-xs text-red-500">{errors[`participant-${index}-amount`]}</p>
        )}
      </div>
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !isPending && onClose()}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] max-w-2xl flex-col gap-0 overflow-hidden p-0"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <div className="border-b px-6 pb-4 pt-5 pr-14">
          <DialogTitle className="text-sm font-medium text-muted-foreground">Record payment</DialogTitle>
          <DialogDescription asChild>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
              {discount && (
                <span className="text-base text-muted-foreground line-through" data-testid="total-before-discount">
                  Nu. {totalAmount.toFixed(2)}
                </span>
              )}
              <span className="text-3xl font-semibold tracking-tight text-foreground" data-testid="payable-total">
                Nu. {payableTotal.toFixed(2)}
              </span>
            </div>
          </DialogDescription>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
          {errors.total && <p className="text-xs text-red-500">{errors.total}</p>}
          {quoteError && <p className="text-xs text-red-500">{quoteError}</p>}
          {billMismatch && (
            <p className="text-xs text-red-500">
              The bill changed (it is now Nu. {quote?.total.toFixed(2)}). Close this window and open the bill again.
            </p>
          )}
          {unresolved && (
            <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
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

          {(discountsAllowed || canCombine) && (
            <div className="flex flex-wrap items-center gap-2">
              {discountsAllowed && (
                <DiscountControl
                  compact
                  applied={discount}
                  amountOff={quote?.discount ?? 0}
                  error={discountError}
                  busy={discountBusy}
                  disabled={isPending || checking || !!unresolved || !quote}
                  onApply={askDiscount}
                  onRemove={async () => void (await askDiscount(null))}
                />
              )}
              {canCombine && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setCombining(true)}
                  disabled={isPending || checking || !!unresolved}
                  title="Pay several tables in one payment, with one payer."
                >
                  <Layers className="mr-1.5 size-3.5" aria-hidden />
                  Combine tables
                </Button>
              )}
            </div>
          )}

          <div
            role="group"
            aria-label="Payment type"
            className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1"
          >
            {(
              [
                ["pay_all", "One person pays"],
                ["split_bill", "Split bill"],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={paymentMode === mode}
                onClick={() => setPaymentMode(mode)}
                className={`min-h-10 rounded-lg px-3 text-sm transition-colors ${
                  paymentMode === mode
                    ? "bg-background font-medium text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {splitting && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                role="group"
                aria-label="How to split"
                className="flex gap-1 rounded-xl bg-muted p-1"
              >
                {(
                  [
                    ["equal", "Equal"],
                    ["by_item", "By item"],
                    ["percentage", "Percentage"],
                  ] as const
                ).map(([strategy, label]) => (
                  <button
                    key={strategy}
                    type="button"
                    aria-pressed={splitStrategy === strategy}
                    onClick={() => setSplitStrategy(strategy)}
                    className={`min-h-9 rounded-lg px-3 text-sm transition-colors ${
                      splitStrategy === strategy
                        ? "bg-background font-medium text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="h-9 w-9 p-0"
                  aria-label="One person less"
                  onClick={() => setParticipantCount((n) => Math.max(MIN_SPLIT_PARTICIPANTS, n - 1))}
                  disabled={participantCount <= MIN_SPLIT_PARTICIPANTS}
                >
                  <Minus className="size-4" aria-hidden />
                </Button>
                <span className="min-w-[4.5rem] text-center text-sm tabular-nums" data-testid="person-count">
                  {effectiveParticipantCount} people
                </span>
                <Button
                  type="button"
                  variant="outline"
                  className="h-9 w-9 p-0"
                  aria-label="One person more"
                  onClick={() => setParticipantCount((n) => Math.min(MAX_SPLIT_PARTICIPANTS, n + 1))}
                  disabled={participantCount >= MAX_SPLIT_PARTICIPANTS}
                >
                  <Plus className="size-4" aria-hidden />
                </Button>
              </div>
            </div>
          )}

          {splitting && splitStrategy === "by_item" && (
            <p
              className={`text-sm ${unassignedTotalCount > 0 ? "text-amber-700" : "text-emerald-700"}`}
              data-testid="items-left"
            >
              {unassignedTotalCount > 0
                ? `${unassignedTotalCount} ${unassignedTotalCount === 1 ? "item is" : "items are"} still to give to someone`
                : "All items are given out"}
            </p>
          )}

          {splitting && splitStrategy === "percentage" && (
            <p className={`text-xs ${Math.abs(percentTotal - 100) > 0.01 ? "text-amber-700" : "text-emerald-700"}`}>
              {percentTotal}% of 100% given out
            </p>
          )}

          {!splitting && participants[0] && renderDetails(participants[0], 0)}

          {splitting && (
            <div className="space-y-2">
              {participants.map((participant, index) => {
                const open = index === activeIndex;
                const pending = pendingOf(participant);
                const isLast = index === participants.length - 1;
                return (
                  <div
                    key={participant.participant_id}
                    className={`overflow-hidden rounded-xl border ${open ? "border-2 border-primary" : ""}`}
                  >
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setOpenPerson(index)}
                      className={`flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left ${
                        open ? "bg-primary/5" : "hover:bg-muted/50"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        <span
                          className={`flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${
                            pending === null ? "bg-emerald-100 text-emerald-700" : "bg-primary/10 text-primary"
                          }`}
                        >
                          {pending === null ? <Check className="size-4" aria-hidden /> : index + 1}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-base font-semibold leading-tight">Person {index + 1}</span>
                          <span
                            className={`block truncate text-sm ${pending === null ? "text-emerald-700" : "text-amber-700"}`}
                          >
                            {pending === null ? `Ready · ${participant.bank_name}` : pending}
                          </span>
                        </span>
                      </span>
                      <span className="shrink-0 text-lg font-semibold tabular-nums">
                        Nu. {Number(participant.amount || 0).toFixed(2)}
                      </span>
                    </button>
                    {open && (
                      <div className="space-y-4 px-4 pb-4 pt-2">
                        {renderDetails(participant, index)}
                        {pending === null && !isLast && (
                          <Button
                            type="button"
                            variant="outline"
                            className="w-full"
                            onClick={() => setOpenPerson(index + 1)}
                          >
                            Next: Person {index + 2}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

        </div>

        <div className="border-t px-6 pb-5 pt-3">
          {/* Shown here, next to Confirm, so a refused Confirm is never silent when the people are scrolled out of view. */}
          {errors.items && (
            <p className="mb-2 text-sm text-red-600" role="alert">
              {errors.items}
            </p>
          )}
          {errors.percentage_total && (
            <p className="mb-2 text-sm text-red-600" role="alert">
              {errors.percentage_total}
            </p>
          )}
          {splitting && (
            <p className="mb-2 text-xs text-muted-foreground" data-testid="ready-count">
              {readyCount} of {participants.length} ready
            </p>
          )}
          <div className="flex gap-3">
            <Button size="touch" variant="outline" onClick={onClose} disabled={isPending}>
              Cancel
            </Button>
            <Button
              size="touch"
              className="flex-1"
              onClick={handleConfirm}
              disabled={isPending || !quote || !userId || !!unresolved || checking || billMismatch}
            >
              {isPending ? "Processing..." : `Confirm Nu. ${payableTotal.toFixed(2)}`}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
