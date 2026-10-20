import type { ParticipantSelectedItem } from "@/lib/types/order";

export type UniqueOrderItem = {
  item_key: string;
  menu_item_id: string;
  size_id: string;
  item_name: string;
  size_name: string;
  unit_price: number;
  quantity: number;
  subtotal: number;
};

export function round2(value: number) {
  return Math.round(value * 100) / 100;
}

export function distributeEqual(totalAmount: number, participantCount: number) {
  if (participantCount <= 0) return [];
  const base = round2(totalAmount / participantCount);
  const amounts = Array.from({ length: participantCount }, () => base);
  const used = round2(base * participantCount);
  const diff = round2(totalAmount - used);
  amounts[participantCount - 1] = round2(amounts[participantCount - 1] + diff);
  return amounts;
}

export function amountsFromPercentages(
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

// Each person pays their items' subtotal plus a proportional share of the
// extras (GST + service charge); rounding drift goes to the last person.
export function distributeByItem(
  baseAmounts: number[],
  orderSubtotal: number,
  totalAmount: number,
): number[] {
  if (!baseAmounts.length) return [];
  const extras = round2(totalAmount - orderSubtotal);
  const raw = baseAmounts.map((base) => {
    if (orderSubtotal <= 0) return round2(totalAmount / baseAmounts.length);
    return round2(base + extras * (base / orderSubtotal));
  });
  const used = round2(raw.reduce((sum, value) => sum + value, 0));
  const diff = round2(totalAmount - used);
  raw[raw.length - 1] = round2(raw[raw.length - 1] + diff);
  return raw;
}

export function toSelectedItems(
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
