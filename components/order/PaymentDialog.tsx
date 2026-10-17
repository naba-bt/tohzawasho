"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { recordPayment } from "@/lib/actions/payment/actions";
import {
  BANK_OPTIONS,
  BankName,
  OrderItemDetail,
  ParticipantSelectedItem,
  PaymentMode,
  RecordPaymentDTO,
  SplitStrategy,
} from "@/lib/types/order";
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

type UniqueOrderItem = {
  item_key: string;
  menu_item_id: string;
  size_id: string;
  item_name: string;
  size_name: string;
  unit_price: number;
  quantity: number;
  subtotal: number;
};

interface PaymentDialogProps {
  orderId: string;
  orderItems: OrderItemDetail[];
  totalAmount: number;
  onClose: () => void;
  onSuccess: (paymentId: string) => void;
}

const MIN_SPLIT_PARTICIPANTS = 2;

function round2(value: number) {
  return Math.round(value * 100) / 100;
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

function distributeEqual(totalAmount: number, participantCount: number) {
  if (participantCount <= 0) return [];
  const base = round2(totalAmount / participantCount);
  const amounts = Array.from({ length: participantCount }, () => base);
  const used = round2(base * participantCount);
  const diff = round2(totalAmount - used);
  amounts[participantCount - 1] = round2(amounts[participantCount - 1] + diff);
  return amounts;
}

function amountsFromPercentages(
  totalAmount: number,
  percentages: number[],
): number[] {
  if (!percentages.length) return [];
  const amounts = percentages.map((p) => round2(totalAmount * (p / 100)));
  const used = round2(amounts.reduce((sum, value) => sum + value, 0));
  const diff = round2(totalAmount - used);
  amounts[amounts.length - 1] = round2(amounts[amounts.length - 1] + diff);
  return amounts;
}

function toSelectedItems(
  uniqueItems: UniqueOrderItem[],
  allocationByItem: Record<string, number>,
): ParticipantSelectedItem[] {
  return uniqueItems
    .map((item) => {
      const quantity = Number(allocationByItem[item.item_key] || 0);
      if (quantity <= 0) return null;
      return {
        selection_id: `${item.item_key}`,
        menu_item_id: item.menu_item_id,
        size_id: item.size_id,
        item_name: item.item_name,
        size_name: item.size_name,
        unit_price: item.unit_price,
        quantity,
        subtotal: round2(quantity * item.unit_price),
      };
    })
    .filter(Boolean) as ParticipantSelectedItem[];
}

export default function PaymentDialog({
  orderId,
  orderItems,
  totalAmount,
  onClose,
  onSuccess,
}: PaymentDialogProps) {
  const [isPending, startTransition] = useTransition();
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

  const splitByItemAmounts = useMemo(() => {
    if (!byItemBaseAmounts.length) return [];
    const extras = round2(totalAmount - orderSubtotal);
    const raw = byItemBaseAmounts.map((base) => {
      if (orderSubtotal <= 0)
        return round2(totalAmount / byItemBaseAmounts.length);
      return round2(base + extras * (base / orderSubtotal));
    });
    const used = round2(raw.reduce((sum, value) => sum + value, 0));
    const diff = round2(totalAmount - used);
    raw[raw.length - 1] = round2(raw[raw.length - 1] + diff);
    return raw;
  }, [byItemBaseAmounts, orderSubtotal, totalAmount]);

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
        if (next[0]) next[0].amount = round2(totalAmount);
      } else if (splitStrategy === "equal") {
        const amounts = distributeEqual(totalAmount, next.length);
        next.forEach((participant, index) => {
          participant.amount = amounts[index] ?? 0;
        });
      } else if (splitStrategy === "percentage") {
        const amounts = amountsFromPercentages(
          totalAmount,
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
  }, [paymentMode, splitStrategy, splitByItemAmounts, totalAmount]);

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
      if (!participant.phone_number.trim())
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
    if (Math.abs(total - round2(totalAmount)) > 0.01) {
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

      const result = await recordPayment(dto);
      if (result.success) {
        const paymentId = result.payment?.id ?? "";
        toast.success("Payment recorded!");
        onSuccess(paymentId);
      } else {
        toast.error(result.error ?? "Failed to record payment");
      }
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="relative bg-background rounded-xl shadow-xl w-full max-w-4xl mx-auto max-h-[90vh] overflow-y-auto">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close payment dialog"
          className="absolute right-3 top-3 z-10 rounded-md p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="px-6 pt-6 pb-4 border-b">
          <h3 className="font-semibold text-base">Record Payment</h3>
          <p className="text-sm text-muted-foreground mt-0.5">
            Total:{" "}
            <span className="font-bold text-foreground">
              Nu. {totalAmount.toFixed(2)}
            </span>
          </p>
        </div>

        <div className="px-6 py-4 space-y-4">
          <div className="space-y-2">
            <Label>Payment Type</Label>
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant={paymentMode === "pay_all" ? "default" : "outline"}
                onClick={() => setPaymentMode("pay_all")}
              >
                One Person Pays All
              </Button>
              <Button
                type="button"
                variant={paymentMode === "split_bill" ? "default" : "outline"}
                onClick={() => setPaymentMode("split_bill")}
              >
                Split Bill
              </Button>
            </div>
          </div>

          {paymentMode === "split_bill" && (
            <>
              <div className="space-y-1.5">
                <Label>Number of Persons</Label>
                <Input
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
                <Label>Split Strategy</Label>
                <Select
                  value={splitStrategy}
                  onValueChange={(value) =>
                    setSplitStrategy(value as Exclude<SplitStrategy, "none">)
                  }
                >
                  <SelectTrigger>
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
                      <div className="space-y-2">
                        <Label>Items</Label>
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
                        <Label>Percentage</Label>
                        <Input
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
                    <Label>Customer Phone Number</Label>
                    <Input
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
                    <Label>Payment Method</Label>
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

                  {!isCash && (
                    <div className="space-y-1.5">
                      <Label>Transaction / Journal Number</Label>
                      <Input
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
        </div>

        <div className="px-6 pb-6 flex gap-3">
          <Button
            variant="outline"
            className="flex-1"
            onClick={onClose}
            disabled={isPending}
          >
            Cancel
          </Button>
          <Button
            className="flex-1 bg-primary hover:bg-primary/90 text-white"
            onClick={handleConfirm}
            disabled={isPending}
          >
            {isPending ? "Processing..." : "Confirm Payment"}
          </Button>
        </div>
      </div>
    </div>
  );
}
