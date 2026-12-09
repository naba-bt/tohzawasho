// components/customer-menu/useOrderList.ts
// The dishes a customer has picked, kept on this phone for this table.
//
// Plan phase 6 replaces the storage with the table's shared list ("Our order", plan 8.1) once the
// customer endpoints exist; the screens only use the functions returned here, so they stay as they
// are. Until then the list is something to show the waiter, and nothing is sent anywhere.
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { MenuItem } from "@/lib/types/menu";
import type { RoundView } from "@/lib/sessions/table-order";
import { priceSummary, sizePrice } from "./price";

export interface OrderLine {
  /** One line per dish, size and note. */
  key: string;
  itemId: string;
  /** The chosen size, or null for a dish with one size. */
  size: string | null;
  qty: number;
  /** The guest's note for the kitchen ("less spicy"), or null. */
  note: string | null;
}

export interface PricedLine extends OrderLine {
  item: MenuItem;
  unitPrice: number;
  /** Can't be ordered any more (sold out, or its size is gone): shown, flagged and left out of
   *  the count and the total. */
  soldOut: boolean;
  /** The chosen size was renamed or removed since it was added. */
  sizeGone: boolean;
  /** Only on the table's shared list: to be packed to take away. Absent = eaten here. */
  toGo?: true;
  /** Only on the table's shared list: who added it, and whether this phone may change it. */
  addedBy?: { guestNumber: number; nickname: string | null } | null;
  mine?: boolean;
  editable?: boolean;
}

export const MAX_QTY = 20;
/** Same limit as a kitchen order line's note. */
export const MAX_NOTE = 200;
// A list left on a phone is forgotten after this long (the next visit is a new meal).
const KEEP_MS = 6 * 60 * 60 * 1000;

/** A note as stored: trimmed, inner whitespace collapsed, at most MAX_NOTE, null when empty. */
export function cleanNote(note: string | null | undefined): string | null {
  const cleaned = (note ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NOTE);
  return cleaned || null;
}

// The same dish with a different note is a different line ("Momo, less spicy" and plain "Momo").
export function lineKey(itemId: string, size: string | null, note: string | null = null): string {
  const base = size ? `${itemId}::${size}` : itemId;
  return note ? `${base}##${note}` : base;
}

function clampQty(qty: number): number {
  return Math.max(0, Math.min(MAX_QTY, Math.floor(qty)));
}

/**
 * The list after a line's note is changed. The line moves to its noted key; when a line with that
 * key already exists the two are joined, unless together they pass MAX_QTY: then nothing changes
 * (ok is false), so a note edit never drops dishes the guest picked.
 */
export function changeNote(
  lines: OrderLine[],
  key: string,
  rawNote: string | null,
): { lines: OrderLine[]; ok: boolean } {
  const note = cleanNote(rawNote);
  const line = lines.find((l) => l.key === key);
  if (!line) return { lines, ok: true };
  const nextKey = lineKey(line.itemId, line.size, note);
  if (nextKey === key) return { lines, ok: true };
  const twin = lines.find((l) => l.key === nextKey);
  if (!twin) {
    return { lines: lines.map((l) => (l.key === key ? { ...l, key: nextKey, note } : l)), ok: true };
  }
  if (twin.qty + line.qty > MAX_QTY) return { lines, ok: false };
  return {
    lines: lines.filter((l) => l.key !== key).map((l) => (l.key === nextKey ? { ...l, qty: twin.qty + line.qty } : l)),
    ok: true,
  };
}

function readStored(storageKey: string): OrderLine[] {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { savedAt?: number; lines?: unknown };
    if (typeof parsed.savedAt !== "number" || Date.now() - parsed.savedAt > KEEP_MS) return [];
    if (!Array.isArray(parsed.lines)) return [];
    return parsed.lines.flatMap((l): OrderLine[] => {
      const line = l as Partial<OrderLine>;
      if (typeof line.itemId !== "string" || typeof line.qty !== "number") return [];
      const size = typeof line.size === "string" ? line.size : null;
      const note = cleanNote(typeof line.note === "string" ? line.note : null);
      const qty = clampQty(line.qty);
      return qty > 0
        ? [{ key: lineKey(line.itemId, size, note), itemId: line.itemId, size, qty, note }]
        : [];
    });
  } catch {
    return [];
  }
}

export function useOrderList(token: string | undefined, menuItems: MenuItem[]): OrderList {
  const storageKey = token ? `tzs-order-${token}` : null;
  const [lines, setLines] = useState<OrderLine[]>([]);
  // The storage key whose saved list has been read; saving waits for it, so the empty first
  // render never overwrites a saved list.
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  // Read after mount (never during render) so the server and first client render agree.
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- one read of browser storage per table */
    setLines(storageKey ? readStored(storageKey) : []);
    setLoadedKey(storageKey);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [storageKey]);

  useEffect(() => {
    if (!storageKey || loadedKey !== storageKey) return;
    try {
      if (lines.length === 0) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, JSON.stringify({ savedAt: Date.now(), lines }));
    } catch {
      // Private mode or full storage: the list still works for this visit.
    }
  }, [lines, storageKey, loadedKey]);

  const add = useCallback(
    (itemId: string, size: string | null, qty = 1, rawNote: string | null = null) => {
      const note = cleanNote(rawNote);
      setLines((current) => {
        const key = lineKey(itemId, size, note);
        const existing = current.find((l) => l.key === key);
        if (existing) {
          return current.map((l) => (l.key === key ? { ...l, qty: clampQty(l.qty + qty) } : l));
        }
        return [...current, { key, itemId, size, qty: clampQty(qty), note }];
      });
    },
    [],
  );

  const setQty = useCallback((key: string, qty: number) => {
    setLines((current) =>
      clampQty(qty) === 0
        ? current.filter((l) => l.key !== key)
        : current.map((l) => (l.key === key ? { ...l, qty: clampQty(qty) } : l)),
    );
  }, []);

  // Adding or changing a note after the fact moves the dish to its noted line; when that line
  // already exists (same dish, size and note), the two are joined. Returns false, and leaves the
  // list as it was, when the join would pass MAX_QTY.
  const setNote = useCallback(
    (key: string, rawNote: string | null): boolean => {
      const result = changeNote(lines, key, rawNote);
      if (result.ok) setLines((current) => changeNote(current, key, rawNote).lines);
      return result.ok;
    },
    [lines],
  );

  const clear = useCallback(() => setLines([]), []);

  const itemsById = useMemo(() => new Map(menuItems.map((i) => [i.id, i])), [menuItems]);

  // Lines for dishes that left the menu are dropped; the rest get today's price.
  const priced = useMemo(
    () =>
      lines.flatMap((line): PricedLine[] => {
        const item = itemsById.get(line.itemId);
        if (!item) return [];
        // A size the owner has since renamed or removed has no price of its own; it is flagged
        // rather than quietly priced as another size.
        const ownPrice = line.size ? sizePrice(item, line.size) : undefined;
        const sizeGone = line.size !== null && ownPrice === undefined;
        const unitPrice = ownPrice ?? priceSummary(item).from;
        const soldOut = item.isAvailable === false || sizeGone;
        return [{ ...line, item, unitPrice, soldOut, sizeGone }];
      }),
    [lines, itemsById],
  );

  const qtyByItem = useMemo(() => {
    const map = new Map<string, number>();
    for (const l of priced) map.set(l.itemId, (map.get(l.itemId) ?? 0) + l.qty);
    return map;
  }, [priced]);

  const count = priced.reduce((sum, l) => sum + (l.soldOut ? 0 : l.qty), 0);
  const total = priced.reduce((sum, l) => sum + (l.soldOut ? 0 : l.qty * l.unitPrice), 0);

  return { lines: priced, count, total, qtyByItem, add, setQty, setNote, clear };
}

/** What the menu screens use: the phone's own list above, or the table's shared one. */
export interface OrderList {
  lines: PricedLine[];
  count: number;
  total: number;
  /**
   * The rates the next send is billed at, from the server: the tab's own when the table has a running tab, else the
   * restaurant's now (audit F06). Only the table's shared list has them; before that the menu's rates are the guide.
   */
  rates?: { gst: number; service: number };
  /** The dish's quantity on this phone's own lines (what its + and - change). */
  qtyByItem: Map<string, number>;
  /** `toGo`: pack this dish to take away (the table's shared list only; the phone's own list has no such thing). */
  add: (itemId: string, size: string | null, qty?: number, note?: string | null, toGo?: boolean) => void;
  setQty: (key: string, qty: number) => void;
  /** False when the note could not be saved here (a join of same-dish lines past the limit). */
  setNote: (key: string, note: string | null) => boolean;
  /**
   * Move some pieces of a line to take away (`toGo` true) or back to eat here; they join the same dish on that side. The
   * table's shared list only: it is also how a dish added with + (which skips the dish sheet) gets its mark.
   */
  movePieces?: (key: string, toGo: boolean, pieces: number) => void;
  clear: () => void;
  /** Set only for the table's shared list ("Our order"). */
  shared?: {
    youGuestNumber: number;
    isCaptain: boolean;
    /** canRemove: this phone may remove that guest (they joined after it, plan next-party 3.9). The server decides. */
    members: Array<{ guestNumber: number; nickname: string | null; isCaptain: boolean; canRemove: boolean }>;
    removeMember: (guestNumber: number) => Promise<void>;
    /** Before the first send the table is a draft; then it waits for the owner; then it is open. */
    status: "draft" | "awaiting_staff" | "open";
    /** The group has stopped ordering and is paying: the bill is read only here (plan next-party 3.3). */
    paying: boolean;
    /** What this party has sent, round by round, with each line's status. */
    rounds: RoundView[];
    /** What has been sent so far, taxes included, or null before the table has an order. */
    sentTotal: number | null;
    /** The same before the rates are added (the bill's subtotal), or null before the table has an order. */
    sentSubtotal: number | null;
    /** A sent dish's picture and whether it has sizes to tell apart; null when the dish has left the menu. */
    dishFor: (menuItemId: string) => { image: string; kind: "food" | "drink"; sized: boolean } | null;
    /** Whether this phone may press Send now. The server decides (who_can_send, the first order); the screen shows the button from it. */
    canSend: boolean;
    /** Why the table's last first order did not go ahead (declined, or no answer in time), until the next Send. */
    notice: string | null;
    sending: boolean;
    sendError: string | null;
    /** Some dishes cannot be ordered: how many could be sent and how many are left out. The guest decides. */
    sendChoice: { sendable: number; unavailable: number } | null;
    dismissSendChoice: () => void;
    /** A send was made and its answer was lost: pressing Send asks the server what became of it first. */
    sendUnsettled: boolean;
    send: (options?: { skipUnavailable?: boolean }) => void;
    undoRound: (roundId: string) => Promise<void>;
    cancelLine: (lineId: string) => Promise<void>;
  };
}
