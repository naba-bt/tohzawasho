"use client";

import { useState, useTransition } from "react";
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
import { BANK_OPTIONS, BankName, RecordPaymentDTO } from "@/lib/types/order";
import toast from "react-hot-toast";

interface PaymentDialogProps {
  orderId: string;
  totalAmount: number;
  onClose: () => void;
  onSuccess: () => void;
}

export default function PaymentDialog({
  orderId,
  totalAmount,
  onClose,
  onSuccess,
}: PaymentDialogProps) {
  const [isPending, startTransition] = useTransition();
  const [form, setForm] = useState({
    phone_number: "",
    journal_number: "",
    bank_name: "" as BankName | "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});

  const isCash = form.bank_name === "Cash";

  const validate = () => {
    const e: Record<string, string> = {};
    if (!form.phone_number.trim()) e.phone_number = "Phone number is required";
    if (!form.bank_name) e.bank_name = "Payment method is required";
    if (!isCash && !form.journal_number.trim())
      e.journal_number = "Journal number is required";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleConfirm = () => {
    if (!validate()) return;
    startTransition(async () => {
      const dto: RecordPaymentDTO = {
        order_id: orderId,
        phone_number: form.phone_number.trim(),
        bank_name: form.bank_name as BankName,
        ...(isCash ? {} : { journal_number: form.journal_number.trim() }),
      };
      const result = await recordPayment(dto);
      if (result.success) {
        toast.success("Payment recorded!");
        onSuccess();
      } else {
        toast.error(result.error ?? "Failed to record payment");
      }
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-background rounded-xl shadow-xl w-full max-w-sm mx-auto">
        {/* Header */}
        <div className="px-6 pt-6 pb-4 border-b">
          <h3 className="font-semibold text-base">Record Payment</h3>
          <p className="text-sm text-muted-foreground mt-0.5">
            Total:{" "}
            <span className="font-bold text-foreground">
              Nu. {totalAmount.toFixed(2)}
            </span>
          </p>
        </div>

        {/* Form */}
        <div className="px-6 py-4 space-y-4">
          {/* Phone number */}
          <div className="space-y-1.5">
            <Label htmlFor="phone_number">Customer Phone Number</Label>
            <Input
              id="phone_number"
              type="tel"
              placeholder="e.g. 17xxxxxx"
              value={form.phone_number}
              onChange={(e) =>
                setForm((f) => ({ ...f, phone_number: e.target.value }))
              }
              className={errors.phone_number ? "border-red-500" : ""}
            />
            {errors.phone_number && (
              <p className="text-xs text-red-500">{errors.phone_number}</p>
            )}
          </div>

          {/* Bank name */}
          <div className="space-y-1.5">
            <Label>Payment Method</Label>
            <Select
              value={form.bank_name}
              onValueChange={(v) =>
                setForm((f) => ({
                  ...f,
                  bank_name: v as BankName,
                  journal_number: "",
                }))
              }
            >
              <SelectTrigger
                className={errors.bank_name ? "border-red-500" : ""}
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
            {errors.bank_name && (
              <p className="text-xs text-red-500">{errors.bank_name}</p>
            )}
          </div>

          {/* Journal number — hidden for Cash */}
          {!isCash && (
            <div className="space-y-1.5">
              <Label htmlFor="journal_number">
                Transaction / Journal Number
              </Label>
              <Input
                id="journal_number"
                placeholder="e.g. TXN123456"
                value={form.journal_number}
                onChange={(e) =>
                  setForm((f) => ({ ...f, journal_number: e.target.value }))
                }
                className={errors.journal_number ? "border-red-500" : ""}
              />
              {errors.journal_number && (
                <p className="text-xs text-red-500">{errors.journal_number}</p>
              )}
            </div>
          )}
        </div>

        {/* Actions */}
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
            className="flex-1 bg-green-600 hover:bg-green-700 text-white"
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
