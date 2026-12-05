"use client";

// PROTOTYPE. Takeaway orders do not exist in the backend yet (an order needs a table), so the screens in this folder
// run on the fake data kept here, in this tab's memory only: nothing is saved and a reload brings the samples back.
// When the backend is ready, this file is the one to replace: `useTakeaways` becomes a read of the real takeaway
// orders, and its actions become the real calls. The packaging prices below are placeholders until the owner sends
// the real list (sizes and prices).

import { useCallback, useState, useSyncExternalStore } from "react";
import type { ItemStatus, OrderItemDetail } from "@/lib/types/order";

export type PackagingOption = { id: string; name: string; price: number };
/** One kind of packaging on a takeaway: copied from the list when chosen, so a later price change does not alter it. */
export type PackagingLine = PackagingOption & { count: number };

// The owner's packaging list, set up once like the menu (name and price) and picked from on every takeaway. These
// are the starting entries; the owner changes them in "Packaging list" (PackagingListDialog). PROTOTYPE: the list is
// kept in this browser only (localStorage) until the backend has a table for it.
export const DEFAULT_PACKAGING: PackagingOption[] = [
  { id: "box-s", name: "Small box", price: 10 },
  { id: "box-m", name: "Medium box", price: 15 },
  { id: "box-l", name: "Large box", price: 25 },
  { id: "cup", name: "Cup", price: 5 },
];
const PACKAGING_KEY = "tzs-takeaway-packaging";
const packagingListeners = new Set<() => void>();
let packagingCache: PackagingOption[] | null = null;
function readPackaging(): PackagingOption[] {
  if (packagingCache) return packagingCache;
  try {
    const saved = JSON.parse(localStorage.getItem(PACKAGING_KEY) ?? "null");
    packagingCache = Array.isArray(saved) ? saved : DEFAULT_PACKAGING;
  } catch {
    packagingCache = DEFAULT_PACKAGING;
  }
  return packagingCache;
}
export function savePackaging(list: PackagingOption[]) {
  packagingCache = list;
  try {
    localStorage.setItem(PACKAGING_KEY, JSON.stringify(list));
  } catch {
    // private mode: it still holds for this visit
  }
  packagingListeners.forEach((l) => l());
}
/** The owner's packaging list (the starting one before the browser has read the saved one). */
export function usePackagingList(): PackagingOption[] {
  return useSyncExternalStore(
    (l) => {
      packagingListeners.add(l);
      return () => {
        packagingListeners.delete(l);
      };
    },
    readPackaging,
    () => DEFAULT_PACKAGING,
  );
}

// The same rates the restaurant uses for a table: GST on the dishes, and the owner confirmed the service charge
// applies to takeaway as well. Packaging is its own line and is not taxed here (still to be confirmed).
export const GST_RATE = 5;
export const SERVICE_RATE = 10;

export type Takeaway = {
  id: string;
  name: string;
  /** Required for a new takeaway: the restaurant calls when it is ready, or the rider calls on the way. */
  phone: string;
  /** Collected at the counter, or delivered (staff still arrange the rider themselves). */
  handover: "pickup" | "delivery";
  /** Where a delivery goes, in the customer's words (a landmark is fine). */
  location?: string;
  created_at: string;
  items: OrderItemDetail[];
  note?: string;
  /** The packaging chosen, with the names and prices it had then. Empty when none is charged. */
  packaging: PackagingLine[];
  /** Staff gave the packaging free (a regular customer, a small order). */
  packagingWaived: boolean;
  paid: boolean;
  payMethod?: string;
};

export type TakeawayBill = {
  dishes: number;
  service: number;
  gst: number;
  packaging: number;
  /** What packaging would have cost, shown struck through when it is waived. */
  packagingFull: number;
  total: number;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export function packagingCost(packaging: PackagingLine[]): number {
  return packaging.reduce((sum, p) => sum + p.price * p.count, 0);
}

export function takeawayBill(t: Pick<Takeaway, "items" | "packaging" | "packagingWaived">): TakeawayBill {
  const dishes = t.items.reduce((sum, i) => sum + i.unit_price * i.quantity, 0);
  const service = round2((dishes * SERVICE_RATE) / 100);
  const gst = round2((dishes * GST_RATE) / 100);
  const packagingFull = packagingCost(t.packaging);
  const packaging = t.packagingWaived ? 0 : packagingFull;
  return { dishes, service, gst, packaging, packagingFull, total: round2(dishes + service + gst + packaging) };
}

/** cooking: something is still being made; ready: everything is made and waits to be collected; handed: given over. */
export type TakeawayStage = "cooking" | "ready" | "handed";

export function takeawayStage(t: Pick<Takeaway, "items">): TakeawayStage {
  if (t.items.length > 0 && t.items.every((i) => i.status === "served")) return "handed";
  if (t.items.length > 0 && t.items.every((i) => i.status === "ready" || i.status === "served")) return "ready";
  return "cooking";
}

export const minutesSince = (iso: string) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));

const NEXT: Record<ItemStatus, ItemStatus | null> = { pending: "preparing", preparing: "ready", ready: "served", served: null };
export const nextStatus = (s: ItemStatus): ItemStatus | null => NEXT[s];

let counter = 0;
export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++counter}`;

function dish(name: string, quantity: number, unit_price: number, status: ItemStatus, size_name = "Regular"): OrderItemDetail {
  const id = newId("sample");
  return { line_id: id, menu_item_id: id, size_id: `${id}-size`, item_name: name, size_name, unit_price, quantity, subtotal: unit_price * quantity, status };
}

function samples(): Takeaway[] {
  const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();
  return [
    {
      id: "t-sample-1",
      name: "Dorji",
      phone: "17 12 34 56",
      handover: "pickup",
      created_at: ago(21),
      items: [dish("Chicken Momo", 2, 140, "ready"), dish("Butter Tea", 2, 40, "ready")],
      packaging: [{ id: "box-m", name: "Medium box", price: 15, count: 1 }, { id: "cup", name: "Cup", price: 5, count: 2 }],
      packagingWaived: false,
      paid: false,
    },
    {
      id: "t-sample-2",
      name: "Pema",
      phone: "17 98 76 54",
      handover: "delivery",
      location: "Changzamtog, near the school gate",
      created_at: ago(9),
      items: [dish("Beef Thukpa", 1, 220, "preparing"), dish("Ema Datshi", 1, 120, "pending")],
      packaging: [{ id: "box-l", name: "Large box", price: 25, count: 1 }],
      packagingWaived: false,
      paid: true,
      payMethod: "Cash",
    },
    {
      id: "t-sample-3",
      name: "Sonam",
      phone: "77 65 43 21",
      handover: "pickup",
      created_at: ago(2),
      items: [dish("Fried Rice", 2, 160, "pending")],
      packaging: [{ id: "box-l", name: "Large box", price: 25, count: 2 }],
      packagingWaived: false,
      paid: false,
    },
    {
      id: "t-sample-4",
      name: "Tashi",
      phone: "17 55 44 33",
      handover: "pickup",
      created_at: ago(14),
      items: [dish("Chicken Momo", 1, 140, "ready")],
      packaging: [{ id: "box-s", name: "Small box", price: 10, count: 1 }],
      packagingWaived: true,
      paid: true,
      payMethod: "DrukPay",
    },
  ];
}

// A takeaway that is handed over and paid is finished: it leaves the list.
const isFinished = (t: Takeaway) => takeawayStage(t) === "handed" && t.paid;

// `enabled` false (the prototype flag is off): no sample takeaways are loaded at all.
export function useTakeaways(enabled = true) {
  const [takeaways, setTakeaways] = useState<Takeaway[]>(enabled ? samples : []);

  const update = useCallback((id: string, change: (t: Takeaway) => Takeaway) => {
    setTakeaways((prev) => prev.map((t) => (t.id === id ? change(t) : t)).filter((t) => !isFinished(t)));
  }, []);

  const add = useCallback((t: Takeaway) => setTakeaways((prev) => [...prev, t]), []);

  const setItemStatus = useCallback(
    (id: string, lineId: string, status: ItemStatus) =>
      update(id, (t) => ({ ...t, items: t.items.map((i) => (i.line_id === lineId ? { ...i, status } : i)) })),
    [update],
  );

  const handOver = useCallback(
    (id: string) => update(id, (t) => ({ ...t, items: t.items.map((i) => ({ ...i, status: "served" as const })) })),
    [update],
  );

  const pay = useCallback((id: string, payMethod: string) => update(id, (t) => ({ ...t, paid: true, payMethod })), [update]);

  // The Undo of a payment. A takeaway that was already handed over left the list when it was paid, so it is put back
  // as it was just before; one still in the list only loses its payment, keeping anything changed since.
  const unpay = useCallback(
    (before: Takeaway) =>
      setTakeaways((prev) =>
        prev.some((t) => t.id === before.id)
          ? prev.map((t) => (t.id === before.id ? { ...t, paid: false, payMethod: undefined } : t))
          : [...prev, { ...before, paid: false, payMethod: undefined }],
      ),
    [],
  );

  const toggleWaive = useCallback((id: string) => update(id, (t) => ({ ...t, packagingWaived: !t.packagingWaived })), [update]);

  // A changed takeaway (its dishes, packaging or who it is for) in place of the old one.
  const replace = useCallback((changed: Takeaway) => update(changed.id, () => changed), [update]);

  return { takeaways, add, replace, setItemStatus, handOver, pay, unpay, toggleWaive };
}
