import type {
  PaymentParticipant,
  ReceiptLineItem,
  ReceiptPaymentLine,
} from "@/lib/types/order";
import { round2 } from "@/lib/utils/split-bill";

type NumericInput = number | string | null | undefined;

export interface ReceiptTotals {
  subtotal: number;
  gst_rate: number;
  gst_amount: number;
  service_charge_rate: number;
  service_charge_amount: number;
  // Difference between the amount actually paid and the lines above (normally 0).
  adjustment: number;
  total: number;
}

// Order lines are stored as JSONB snapshots; keep only lines that were actually
// ordered and fill in sensible defaults for anything missing.
export function normalizeReceiptItems(items: unknown): ReceiptLineItem[] {
  if (!Array.isArray(items)) return [];

  return items
    .map((item) => {
      const row = item as Partial<ReceiptLineItem> & {
        item_name?: string;
        size_name?: string;
        unit_price?: number | string;
        quantity?: number | string;
        subtotal?: number | string;
      };

      const quantity = Number(row.quantity || 0);
      const unitPrice = round2(Number(row.unit_price || 0));
      const subtotal = round2(Number(row.subtotal || quantity * unitPrice));

      return {
        line_id: row.line_id,
        item_name: row.item_name || "Unknown item",
        size_name: row.size_name || "Regular",
        quantity,
        unit_price: unitPrice,
        subtotal,
      };
    })
    .filter((item) => item.quantity > 0);
}

// The lines are derived from the rounded subtotal and rates (Supabase returns
// numeric columns as strings, hence NumericInput). When the amount that was
// actually paid is known it is the source of truth for the total: if the order
// changed after payment, the difference is printed as an adjustment so the bill
// still adds up and never disagrees with the payment lines.
export function computeReceiptTotals(
  subtotalInput: NumericInput,
  gstRateInput: NumericInput,
  serviceChargeRateInput: NumericInput,
  paidTotalInput?: NumericInput,
): ReceiptTotals {
  const subtotal = round2(Number(subtotalInput || 0));
  const gstRate = round2(Number(gstRateInput || 0));
  const serviceChargeRate = round2(Number(serviceChargeRateInput || 0));
  const gstAmount = round2(subtotal * (gstRate / 100));
  const serviceChargeAmount = round2(subtotal * (serviceChargeRate / 100));
  const linesTotal = round2(subtotal + gstAmount + serviceChargeAmount);

  const hasPaidTotal =
    paidTotalInput !== null &&
    paidTotalInput !== undefined &&
    paidTotalInput !== "" &&
    Number.isFinite(Number(paidTotalInput));
  const total = hasPaidTotal ? round2(Number(paidTotalInput)) : linesTotal;

  return {
    subtotal,
    gst_rate: gstRate,
    gst_amount: gstAmount,
    service_charge_rate: serviceChargeRate,
    service_charge_amount: serviceChargeAmount,
    adjustment: round2(total - linesTotal),
    total,
  };
}

// One line per payer, ordered by person. Phone numbers are never included (the
// bill is handed to customers) and cash payments have no journal number.
export function buildPaidByLines(
  participants: PaymentParticipant[] | null | undefined,
): ReceiptPaymentLine[] {
  return (participants ?? [])
    .map((participant, index) => ({
      person_index: participant.person_index || index + 1,
      bank_name: participant.bank_name,
      journal_number:
        participant.bank_name === "Cash"
          ? null
          : participant.journal_number || null,
      amount: round2(Number(participant.amount || 0)),
    }))
    .sort((a, b) => a.person_index - b.person_index);
}
