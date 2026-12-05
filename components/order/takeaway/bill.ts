// The pure part of the takeaway screens (no server calls, so it can be tested on its own): the bill as the server works it
// out, and how far along a takeaway is.
import { chargesFor, fromCents, toCents } from "@/lib/billing/money";
import type { OpenTakeaway, PackagingOptionRow } from "@/lib/orders/takeaway";

export type PackagingOption = PackagingOptionRow;
/** One kind of packaging on a takeaway: copied from the list when chosen, so a later price change does not alter it. */
export type PackagingLine = PackagingOption & { count: number };
export type Takeaway = OpenTakeaway;
export type Rates = { gst: number; service: number };

export type TakeawayBill = {
  dishes: number;
  service: number;
  gst: number;
  packaging: number;
  /** What packaging would have cost, shown struck through when it is waived. */
  packagingFull: number;
  total: number;
};

/** The bill the server works out (lib/billing/money.ts is the one place the sums are done): GST and service charge on the
 *  dishes only, packaging added on top, and nothing for packaging that was given free. */
export function takeawayBill(
  t: { items: { unit_price: number; quantity: number }[]; packaging: PackagingLine[]; packagingWaived: boolean },
  rates: Rates,
): TakeawayBill {
  const dishes = fromCents(t.items.reduce((sum, i) => sum + toCents(i.unit_price) * i.quantity, 0));
  const charges = chargesFor(dishes, rates.gst, rates.service);
  const packagingFull = fromCents(t.packaging.reduce((sum, p) => sum + toCents(p.price) * p.count, 0));
  const packaging = t.packagingWaived ? 0 : packagingFull;
  return {
    dishes,
    service: charges.service_charge,
    gst: charges.gst,
    packaging,
    packagingFull,
    total: fromCents(toCents(charges.total) + toCents(packaging)),
  };
}

/** cooking: something is still being made; ready: everything is made and waits to be collected; handed: given over. */
export type TakeawayStage = "cooking" | "ready" | "handed";

export function takeawayStage(t: Pick<Takeaway, "items">): TakeawayStage {
  if (t.items.length > 0 && t.items.every((i) => i.status === "served")) return "handed";
  if (t.items.length > 0 && t.items.every((i) => i.status === "ready" || i.status === "served")) return "ready";
  return "cooking";
}
