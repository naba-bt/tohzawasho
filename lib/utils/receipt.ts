import type {
  PaymentParticipant,
  ReceiptLineItem,
  ReceiptPaymentLine,
} from "@/lib/types/order";
import { round2 } from "@/lib/utils/split-bill";
import { chargesFor } from "@/lib/billing/money";

type NumericInput = number | string | null | undefined;

export interface ReceiptTotals {
  subtotal: number;
  gst_rate: number;
  gst_amount: number;
  service_charge_rate: number;
  service_charge_amount: number;
  // Difference between the amount actually paid and the lines above (normally 0).
  adjustment: number;
  // Taken off the bill by a discount; 0 for a payment without one.
  discount_amount: number;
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
  // The shared helper: exact whole-chhertum sums, each charge rounded half-up (not Math.round on floats).
  const { gst: gstAmount, service_charge: serviceChargeAmount, total: linesTotal } = chargesFor(
    subtotal,
    gstRate,
    serviceChargeRate,
  );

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
    discount_amount: 0,
    total,
  };
}

// A payment that carries a snapshot (billing 2/5): the bill as it was worked out when it was paid. The discount, the
// charges and the net due are the saved ones, so a discount shows as its own line and never as an adjustment. The
// database holds net due equal to subtotal - discount + GST + service charge, so the adjustment is 0. The rates stay the
// order's stored ones (they label the lines).
export function snapshotReceiptTotals(
  order: { gst_rate: NumericInput; service_charge_rate: NumericInput },
  payment: {
    subtotal_before_discount: NumericInput;
    discount_amount: NumericInput;
    gst_amount: NumericInput;
    service_charge_amount: NumericInput;
    net_due: NumericInput;
    /** Packaging on a takeaway: part of the net due, outside GST and the service charge, and its own line on the receipt. */
    packaging_amount?: NumericInput;
  },
): ReceiptTotals {
  const subtotal = round2(Number(payment.subtotal_before_discount || 0));
  const discount = round2(Number(payment.discount_amount || 0));
  const gstAmount = round2(Number(payment.gst_amount || 0));
  const serviceChargeAmount = round2(Number(payment.service_charge_amount || 0));
  const packaging = round2(Number(payment.packaging_amount || 0));
  const total = round2(Number(payment.net_due || 0));
  return {
    subtotal,
    gst_rate: round2(Number(order.gst_rate || 0)),
    gst_amount: gstAmount,
    service_charge_rate: round2(Number(order.service_charge_rate || 0)),
    service_charge_amount: serviceChargeAmount,
    adjustment: round2(total - (subtotal - discount + gstAmount + serviceChargeAmount + packaging)),
    discount_amount: discount,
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
