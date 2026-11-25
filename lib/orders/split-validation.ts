// Strict checks on a payment's payers (audit F08, issue #118).
//
// The owner's dialog works the split out and only disables its own button. The server must not take its word for
// it: a stale dialog, another device or a direct call could send ids that are not on the bill, quantities that do
// not add up, or amounts that do not follow from the split. Two layers, both pure so they are easy to test:
//   - `payerProblem`: what can be checked from the request alone (methods, phone, amounts, percentages);
//   - `splitProblem`: what needs the bill itself (its total and its billable lines), run under the order's lock.
// Each returns a plain-language message for the owner, or null when everything is fine.

import { BANK_OPTIONS } from "@/lib/types/order";
import type { PaymentMode, PaymentParticipant, SplitStrategy } from "@/lib/types/order";
import { amountsFromPercentages, distributeByItem, distributeEqual, round2 } from "@/lib/utils/split-bill";

// Amounts are worked out to the paisa and the last payer takes the rounding, so a worked-out amount and a sent one
// can differ by a rounding step or two and still be the same split.
const STEP = 0.01;
const near = (a: number, b: number, payers: number) => Math.abs(a - b) <= STEP * Math.max(1, payers) + 1e-9;

const STRATEGIES_FOR: Record<PaymentMode, SplitStrategy[]> = {
  pay_all: ["none"],
  split_bill: ["equal", "by_item", "percentage"],
};

const isCash = (p: Pick<PaymentParticipant, "bank_name">) => p.bank_name === "Cash";

// A line of the bill that counts for payment: held and cancelled dishes are not on the bill.
export type BillableLine = { menu_item_id: string; size_id: string; unit_price: number; quantity: number };

export function payerProblem(
  paymentMode: PaymentMode,
  splitStrategy: SplitStrategy,
  participants: PaymentParticipant[],
): string | null {
  if (!STRATEGIES_FOR[paymentMode]?.includes(splitStrategy)) {
    return paymentMode === "pay_all"
      ? "A single payment cannot be split"
      : "Choose how the bill is split: equally, by item or by percentage";
  }
  if (!participants.length) return "At least one payer is required";
  if (paymentMode === "pay_all" && participants.length !== 1) return "A single payment must have exactly one payer";
  if (paymentMode === "split_bill" && participants.length < 2) return "A split bill must have at least two payers";

  const ids = new Set<string>();
  const positions = new Set<number>();
  for (const p of participants) {
    if (!BANK_OPTIONS.includes(p.bank_name)) return "Payer payment method is not recognised";
    // Cash is handed over at the table: no phone or journal number to ask for.
    if (!isCash(p) && !p.phone_number?.trim()) return "Payer phone number is required for non-cash payments";
    if (!isCash(p) && !p.journal_number?.trim()) return "Journal number is required for non-cash payment methods";
    if (!Number.isFinite(p.amount) || p.amount <= 0) return "Payer amount must be greater than zero";
    if (ids.has(p.participant_id)) return "Each payer must be listed once";
    ids.add(p.participant_id);
    if (!Number.isInteger(p.person_index) || p.person_index < 1 || positions.has(p.person_index)) {
      return "Each payer must have their own position (1, 2, 3 ...)";
    }
    positions.add(p.person_index);

    if (splitStrategy === "percentage") {
      if (p.percentage === null || p.percentage === undefined || !Number.isFinite(p.percentage) || p.percentage <= 0 || p.percentage > 100) {
        return "Every payer needs a percentage above 0 and up to 100";
      }
    } else if (p.percentage !== null && p.percentage !== undefined) {
      return "Percentages are only used when splitting by percentage";
    }
    if (splitStrategy !== "by_item" && (p.selected_items?.length ?? 0) > 0) {
      return "Items are only used when splitting by item";
    }
  }

  if (splitStrategy === "percentage") {
    const total = round2(participants.reduce((sum, p) => sum + Number(p.percentage), 0));
    if (Math.abs(total - 100) > STEP) return "Percentages must total 100";
  }
  return null;
}

export function splitProblem(input: {
  paymentMode: PaymentMode;
  splitStrategy: SplitStrategy;
  participants: PaymentParticipant[];
  orderTotal: number;
  lines: BillableLine[];
}): string | null {
  const { paymentMode, splitStrategy, participants, orderTotal, lines } = input;
  if (paymentMode !== "split_bill") return null;
  const payers = participants.length;
  const amounts = participants.map((p) => round2(Number(p.amount)));

  const expected = (want: number[]): string | null =>
    want.every((value, i) => near(amounts[i], value, payers))
      ? null
      : "The amounts do not match how the bill was split. Close this window and split the bill again.";

  if (splitStrategy === "equal") return expected(distributeEqual(orderTotal, payers));
  if (splitStrategy === "percentage") {
    return expected(amountsFromPercentages(orderTotal, participants.map((p) => Number(p.percentage))));
  }
  if (splitStrategy !== "by_item") return null;

  // By item: every item is the bill's own, and every portion of the bill goes to exactly one payer.
  const billed = new Map<string, { quantity: number; prices: Set<number> }>();
  for (const line of lines) {
    const key = `${line.menu_item_id}::${line.size_id}`;
    const entry = billed.get(key) ?? { quantity: 0, prices: new Set<number>() };
    entry.quantity += Number(line.quantity);
    entry.prices.add(round2(Number(line.unit_price)));
    billed.set(key, entry);
  }

  // The same dish at two prices on one bill (the price changed during the tab) cannot be given out by item: the
  // payers' items name a dish, not a priced line, so who owes what is ambiguous and could not be checked. Refuse it
  // rather than accept any amounts; an equal or percentage split, or one payment, works on every bill.
  if ([...billed.values()].some((entry) => entry.prices.size > 1)) {
    return "This bill has the same dish at two different prices, so it cannot be split by item. Split it equally or by percentage, or take one payment.";
  }

  const assigned = new Map<string, number>();
  const base = participants.map((p) => {
    let subtotal = 0;
    const seen = new Set<string>();
    for (const item of p.selected_items ?? []) {
      const key = `${item.menu_item_id}::${item.size_id}`;
      const entry = billed.get(key);
      if (!entry) return NaN;
      if (item.selection_id !== key || seen.has(key)) return NaN;
      seen.add(key);
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) return NaN;
      const price = [...entry.prices][0];
      if (round2(Number(item.unit_price)) !== price || round2(Number(item.subtotal)) !== round2(item.quantity * price)) return NaN;
      assigned.set(key, (assigned.get(key) ?? 0) + item.quantity);
      subtotal += item.quantity * Number(item.unit_price);
    }
    return round2(subtotal);
  });
  const INVALID = "Those items are not all on this bill. Close this window and split the bill again.";
  if (base.some((value) => Number.isNaN(value))) return INVALID;
  for (const [key, entry] of billed) {
    if ((assigned.get(key) ?? 0) !== entry.quantity) {
      return "Every item must be given to exactly one payer. Close this window and split the bill again.";
    }
  }
  if (participants.some((p) => (p.selected_items?.length ?? 0) === 0)) return "Every payer needs at least one item";

  const orderSubtotal = round2(lines.reduce((sum, line) => sum + Number(line.quantity) * Number(line.unit_price), 0));
  return expected(distributeByItem(base, orderSubtotal, orderTotal));
}
