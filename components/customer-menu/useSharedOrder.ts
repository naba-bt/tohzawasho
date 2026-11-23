// components/customer-menu/useSharedOrder.ts
// The table's shared list ("Our order", plan 8.1) behind the same functions the menu already uses for a
// phone's own list, plus the steps before it: asking for a name, starting the table's list or asking
// to join it, and waiting to be let in.
//
// A tap shows at once on this phone and goes to the server in the background (see useTableSession);
// the server's list replaces what is shown as soon as the changes are done, so what stays on screen
// is always what the table really has. A dish tapped before the guest has a place at the table is kept
// and added when they get one.
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import type { BasketRow, BasketView } from "@/lib/sessions/basket";
import type { MenuItem } from "@/lib/types/menu";
import { priceSummary } from "./price";
import {
  callApi as requestApi,
  explain,
  isAtTable,
  nextRequestKey,
  resumeHere,
  rowsToSend,
  sendWords,
  takeBackWords,
  type RequestKey,
} from "./tableSessionApi";
import { useTableSession, type SessionSnapshot } from "./useTableSession";
import { MAX_QTY, cleanNote, type OrderList, type PricedLine } from "./useOrderList";

type Pending = { itemId: string; size: string | null; qty: number; note: string | null };

/** The question the screen is asking this guest, or null. */
export type Gate = "name" | "join" | "waiting" | "declined" | "elsewhere" | null;

export type SharedOrder = OrderList & {
  /** The guest's place at the table: none yet, waiting to be let in, or at the table. */
  access: "unknown" | "none" | "waiting" | "declined" | "member" | "elsewhere";
  /** The number of the table this browser is at, when it is not the one on screen (else null). */
  elsewhere: string | null;
  gate: Gate;
  gateError: string | null;
  /** The name of the person who started the order at this table, for the join screens (null when not known). */
  captainName: string | null;
  busy: boolean;
  /** The closed table this browser could continue, when the owner may be asked. */
  canResume: boolean;
  /** This table's own resume request is waiting for the owner. */
  resumeWaiting: boolean;
  submitName: (name: string) => Promise<void>;
  closeGate: () => void;
  reopenWaiting: () => void;
  respondToJoin: (requestId: string, decision: "allow" | "decline") => Promise<void>;
  removeMember: (guestNumber: number) => Promise<void>;
  snapshot: SessionSnapshot | null;
};

const STAND_IN = (row: BasketRow): MenuItem => ({
  id: row.menuItemId,
  name: row.itemName,
  description: "",
  price: {},
  sizes: [],
  image: "",
  isVeg: null,
  isAvailable: false,
  category: "",
});

export function useSharedOrder(
  token: string | undefined,
  menuItems: MenuItem[],
  enabled: boolean,
  /** The table whose menu is on screen: the shared list is only this table's list. */
  tableId: string,
): SharedOrder {
  const callApi = (...args: Parameters<typeof requestApi>) => requestApi(args[0], args[1], args[2], tableId);
  const [gate, setGate] = useState<Gate>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  // Who started the order this phone is about to ask to join: told with "already has an order", then by the visitor view.
  const [joinCaptain, setJoinCaptain] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ackDeclined, setAckDeclined] = useState(false);
  // The rows as this phone shows them, until the server's answer replaces them.
  const [overlay, setOverlay] = useState<{ base: SessionSnapshot | null; rows: BasketRow[] } | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const sendingRef = useRef(false);
  // The key of the send in flight or last tried: the same rows sent again (a lost answer) use the same key.
  const sendKey = useRef<RequestKey | null>(null);
  const pending = useRef<Pending | null>(null);
  const tmpCount = useRef(0);
  // Rows shown before the server gave them an id, and the id it gave.
  const realIds = useRef(new Map<string, string>());

  const addNowRef = useRef<(p: Pending) => void>(() => {});
  // The same rows as `overlay`, readable straight away by a second tap that comes before the next render.
  const overlayRef = useRef<{ base: SessionSnapshot | null; rows: BasketRow[] } | null>(null);

  const { snapshot, snapshotRef, refresh, run } = useTableSession(enabled, tableId, (before, after) => {
    const was = before?.view.state;
    const is = after.view.state;
    if (after.view.state === "member" && was !== "member" && was !== undefined) {
      toast(
        after.view.you.isCaptain
          ? `You started the order for Table ${after.view.tableNumber}. You decide who joins.`
          : `You joined Table ${after.view.tableNumber}. Your dishes are in Our order.`,
        { duration: 6000 },
      );
    }
    if (is === "none" && was === "member") toast(explain("not_a_member"), { duration: 6000 });
    // The owner's answer to the table's first order arrives as a change of the table's status.
    if (before?.view.state === "member" && after.view.state === "member" && before.view.status === "awaiting_staff") {
      if (after.view.status === "open") {
        toast(`Table ${after.view.tableNumber} is open and your order was sent.`, { duration: 6000 });
      } else if (after.view.status === "draft") {
        toast("We could not confirm your table. Please ask the owner.", { duration: 8000 });
      }
    }
    if (isAtTable(after.view, tableId) && pending.current) {
      const p = pending.current;
      pending.current = null;
      addNowRef.current(p);
    }
  });

  const itemsById = useMemo(() => new Map(menuItems.map((i) => [i.id, i])), [menuItems]);
  const view = snapshot?.view;
  // Admitted at the table on screen. A member of another table sees none of its list here, and none of
  // the changes below reach it: its cookie would otherwise write to that table from this menu.
  const member = view?.state === "member" && isAtTable(view, tableId) ? view : null;
  const elsewhere = view?.state === "member" && !member ? view.tableNumber : null;
  const serverRows = member ? snapshot?.basket?.rows : undefined;
  const rows = overlay && overlay.base === snapshot ? overlay.rows : (serverRows ?? []);
  const locked = member ? (snapshot?.basket?.locked ?? false) : false;

  const hereNow = (): SessionSnapshot | null => {
    const now = snapshotRef.current;
    return now && isAtTable(now.view, tableId) ? now : null;
  };
  const currentRows = (): BasketRow[] => {
    const now = hereNow();
    const shown = overlayRef.current;
    return shown && shown.base === now ? shown.rows : (now?.basket?.rows ?? []);
  };
  const showRows = (next: BasketRow[]) => {
    overlayRef.current = { base: snapshotRef.current, rows: next };
    setOverlay(overlayRef.current);
    setSendError(null); // a changed list is a new question for Send

  };
  const tell = (reason: string | undefined) => toast.error(explain(reason));

  // A change is refused up front, not shown and then taken back: the server would refuse it anyway.
  const refused = (): boolean => {
    const now = hereNow();
    if (!now) return true;
    if (now.basket?.locked) {
      tell("list_locked");
      return true;
    }
    return false;
  };

  const changeQty = (id: string, qty: number) => {
    if (refused()) return;
    const rowsNow = currentRows();
    const row = rowsNow.find((r) => r.id === id);
    if (!row) return;
    const quantity = Math.min(MAX_QTY, Math.floor(qty));
    if (quantity === row.quantity) return;
    showRows(quantity <= 0 ? rowsNow.filter((r) => r.id !== id) : rowsNow.map((r) => (r.id === id ? { ...r, quantity } : r)));
    void run(async () => {
      const real = realIds.current.get(id) ?? id;
      if (real.startsWith("tmp-")) return; // its own add did not go through
      const result =
        quantity <= 0
          ? await callApi(`/api/table-session/basket/${real}`, "DELETE")
          : await callApi(`/api/table-session/basket/${real}`, "PATCH", { quantity });
      if (!result.ok && result.reason !== "not_found") tell(result.reason);
    });
  };

  // The server keeps same-dish rows apart, so a note is never refused for a join here: a refusal
  // (locked list) is told by its own message, and the editor closes.
  const changeNote = (id: string, rawNote: string | null): boolean => {
    if (refused()) return true;
    const note = cleanNote(rawNote);
    const rowsNow = currentRows();
    const row = rowsNow.find((r) => r.id === id);
    if (!row || row.note === note) return true;
    showRows(rowsNow.map((r) => (r.id === id ? { ...r, note } : r)));
    void run(async () => {
      const real = realIds.current.get(id) ?? id;
      if (real.startsWith("tmp-")) return;
      const result = await callApi(`/api/table-session/basket/${real}`, "PATCH", { note });
      if (!result.ok) tell(result.reason);
    });
    return true;
  };

  const addNow = (p: Pending) => {
    const now = hereNow();
    if (!now || now.view.state !== "member") return;
    if (now.basket?.locked) return tell("list_locked");
    const item = itemsById.get(p.itemId);
    const sizeName = p.size ?? item?.sizes[0];
    const sizeId = item && sizeName ? item.sizeIds?.[sizeName.toLowerCase()] : undefined;
    if (!item || !sizeName || !sizeId) return tell("dish_unavailable");
    const note = cleanNote(p.note);
    const rowsNow = currentRows();
    // The same dish, size and note again is one more on the guest's own line, not a new row.
    const same = rowsNow.find((r) => r.mine && r.menuItemId === item.id && r.sizeId === sizeId && r.note === note);
    if (same) return changeQty(same.id, same.quantity + p.qty);
    if (rowsNow.length >= 30) return tell("list_full");
    const quantity = Math.max(1, Math.min(MAX_QTY, Math.floor(p.qty)));
    const tmp = `tmp-${++tmpCount.current}`;
    showRows([
      ...rowsNow,
      {
        id: tmp,
        version: 0,
        menuItemId: item.id,
        sizeId,
        itemName: item.name,
        sizeName,
        unitPrice: item.price[sizeName.toLowerCase()] ?? priceSummary(item).from,
        quantity,
        note,
        addedBy: { guestNumber: now.view.you.guestNumber, nickname: now.view.you.nickname },
        mine: true,
        available: true,
      },
    ]);
    void run(async () => {
      const result = await callApi("/api/table-session/basket", "POST", { menuItemId: item.id, sizeId, quantity, note });
      if (result.ok) realIds.current.set(tmp, String(result.rowId));
      else tell(result.reason);
    });
  };
  useEffect(() => {
    addNowRef.current = addNow;
  });

  const add = useCallback(
    (itemId: string, size: string | null, qty = 1, note: string | null = null) => {
      const p = { itemId, size, qty, note };
      const go = (now: SessionSnapshot | null) => {
        if (isAtTable(now?.view, tableId)) return addNowRef.current(p);
        if (now?.view.state === "member") {
          // Admitted at another table: the dish is not added here, and the guest is told why.
          pending.current = null;
          setGateError(null);
          return setGate("elsewhere");
        }
        pending.current = p;
        setGateError(null);
        // Someone who asked to join is waiting, or was told no (or got no answer) and may ask again; anyone
        // else is asked for a name.
        setGate(now?.view.state === "visitor" ? (now.view.waiting ? "waiting" : "declined") : "name");
      };
      if (snapshotRef.current) go(snapshotRef.current);
      else void refresh().then(go); // the first answer has not arrived yet
    },
    [refresh, snapshotRef, tableId],
  );

  // Sends exactly the rows the server holds now, after this phone's own changes have gone through, so the
  // versions are current. Dishes that cannot be ordered stay on the list; the rest are sent.
  const send = () => {
    if (sendingRef.current || !hereNow()) return;
    sendingRef.current = true;
    setSending(true);
    setSendError(null);
    // Before the table is open the send is its first order, which the owner confirms.
    const atSend = hereNow()?.view;
    const firstOrder = atSend?.state === "member" && atSend.status !== "open";
    void run(async () => {
      try {
        const got = await callApi("/api/table-session", "GET");
        const rows = rowsToSend((got.basket as BasketView | undefined)?.rows ?? []);
        if (rows.length === 0) return setSendError(sendWords("nothing_to_send"));
        sendKey.current = nextRequestKey(sendKey.current, rows);
        const result = await callApi("/api/table-session/send", "POST", { rows, clientRequestId: sendKey.current.id });
        if (!result.ok) return setSendError(sendWords(result.reason));
        sendKey.current = null;
        if (result.replayed) toast("That order was already sent.", { duration: 5000 });
        else if (typeof result.undoSeconds === "number") toast(`Sent. You can take it back for ${result.undoSeconds} seconds.`, { duration: 5000 });
        else if (firstOrder) toast("Staff will confirm your table in a moment. Your order is saved.", { duration: 6000 });
        else toast("The owner will confirm this order in a moment.", { duration: 6000 });
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    });
  };

  const undoRound = async (roundId: string) => {
    const result = await run(() => callApi(`/api/table-session/rounds/${roundId}/undo`, "POST"));
    if (!result.ok) return void toast.error(takeBackWords(result.reason));
    toast(result.undone === "withdrawn" ? "Your order was taken back. Your dishes are in Our order." : "Taken back. Your dishes are in Our order.", { duration: 5000 });
  };

  const cancelLine = async (lineId: string) => {
    const result = await run(() => callApi(`/api/table-session/lines/${lineId}/cancel`, "POST"));
    if (!result.ok) return void toast.error(takeBackWords(result.reason));
    toast("Cancelled.", { duration: 4000 });
  };

  const me = member?.you;
  const youGuestNumber = me?.guestNumber ?? 0;
  const isCaptain = me?.isCaptain ?? false;

  const lines: PricedLine[] = rows.map((row) => {
    const item = itemsById.get(row.menuItemId) ?? STAND_IN(row);
    const sizeGone = row.sizeName === "?";
    const soldOut = !row.available || item.isAvailable === false || sizeGone;
    return {
      key: row.id,
      itemId: row.menuItemId,
      size: item.sizes.length > 1 ? row.sizeName : null,
      qty: row.quantity,
      note: row.note,
      item,
      unitPrice: row.unitPrice,
      soldOut,
      sizeGone,
      addedBy: row.addedBy,
      mine: row.mine,
      editable: row.mine || isCaptain,
    };
  });
  const count = lines.reduce((sum, l) => sum + (l.soldOut ? 0 : l.qty), 0);
  const total = lines.reduce((sum, l) => sum + (l.soldOut ? 0 : l.qty * l.unitPrice), 0);
  const qtyByItem = new Map<string, number>();
  for (const l of lines) if (l.mine) qtyByItem.set(l.itemId, (qtyByItem.get(l.itemId) ?? 0) + l.qty);

  const clear = () => {
    if (refused()) return;
    for (const row of currentRows()) if (row.mine || isCaptain) changeQty(row.id, 0);
  };

  const access: SharedOrder["access"] = !snapshot
    ? "unknown"
    : snapshot.view.state === "member"
      ? member
        ? "member"
        : "elsewhere"
      : snapshot.view.state === "visitor"
        ? snapshot.view.waiting
          ? "waiting"
          : "declined"
        : resumeHere(snapshot.resume, tableId)?.state === "waiting"
          ? "waiting"
          : "none";

  const submitName = async (rawName: string) => {
    const nickname = rawName.trim();
    if (!token || !nickname) return setGateError(explain("bad_name"));
    setBusy(true);
    setGateError(null);
    const canResume = resumeHere(snapshotRef.current?.resume, tableId)?.state === "can_resume";
    const start = () => callApi(`/api/t/${encodeURIComponent(token)}/draft`, "POST", { nickname });
    let result = canResume
      ? await callApi("/api/table-session/resume", "POST", { nickname, tableId })
      : gate === "join" || access === "declined"
        ? await callApi(`/api/t/${encodeURIComponent(token)}/join`, "POST", { nickname })
        : await start();
    // Told no at another table, and this one has no order yet (or it just ended): start it instead of asking.
    if (!result.ok && result.reason === "no_session") result = await start();
    if (!result.ok && result.reason === "session_exists") {
      // Someone is already ordering here: the same name is used to ask to join.
      setBusy(false);
      setJoinCaptain(typeof result.captainName === "string" ? result.captainName : null);
      setGate("join");
      return;
    }
    if (!result.ok) {
      setBusy(false);
      setGateError(explain(result.reason));
      if (result.reason === "already_here") void refresh();
      return;
    }
    setAckDeclined(false);
    const next = await refresh();
    setBusy(false);
    // At the table: the dish that was tapped goes on the list (by the apply step above). Otherwise the
    // guest is waiting for an answer.
    setGate(next?.view.state === "member" ? null : "waiting");
  };

  const closeGate = () => {
    if (gate === "declined" || access === "declined") setAckDeclined(true);
    // Closing the question forgets the dish that was tapped before it.
    if (access !== "waiting") pending.current = null;
    setGate(null);
    setGateError(null);
  };

  const respondToJoin = async (requestId: string, decision: "allow" | "decline") => {
    const result = await callApi(`/api/table-session/join-requests/${requestId}/respond`, "POST", { decision });
    if (!result.ok && result.reason !== "already_answered") tell(result.reason);
    void refresh();
  };

  const removeMember = async (guestNumber: number) => {
    const result = await callApi(`/api/table-session/members/${guestNumber}/remove`, "POST", {});
    if (!result.ok) tell(result.reason);
    void refresh();
  };

  // What the server says wins over the step the guest was on: once they are at the table no question is
  // left, and a wait that ended in a no is shown as the no.
  // Being let in (or waiting again) ends an earlier "not now", so a later no or removal is shown again.
  if (ackDeclined && (access === "member" || access === "waiting")) setAckDeclined(false);
  const declinedNow = access === "declined" && !ackDeclined;
  const shownGate: Gate =
    access === "member" || (gate === "elsewhere" && access !== "elsewhere")
      ? null
      : gate === "waiting" && access !== "waiting" ? (declinedNow ? "declined" : null) : (gate ?? (declinedNow ? "declined" : null));

  return {
    lines,
    count,
    total,
    qtyByItem,
    add,
    setQty: changeQty,
    setNote: changeNote,
    clear,
    shared: member
      ? {
          youGuestNumber,
          isCaptain,
          locked,
          members: member.members,
          removeMember,
          status: member.status,
          rounds: snapshot?.order?.rounds ?? [],
          sentTotal: snapshot?.order?.total ?? null,
          sentSubtotal: snapshot?.order?.subtotal ?? null,
          dishFor: (id: string) => {
            const dish = itemsById.get(id);
            return dish ? { image: dish.image, kind: dish.kind === "drink" ? "drink" : "food", sized: dish.sizes.length > 1 } : null;
          },
          sending,
          sendError,
          send,
          undoRound,
          cancelLine,
        }
      : undefined,
    access,
    elsewhere,
    gate: shownGate,
    gateError,
    captainName: (snapshot?.view.state === "visitor" ? snapshot.view.captainName : null) ?? joinCaptain,
    busy,
    canResume: resumeHere(snapshot?.resume, tableId)?.state === "can_resume",
    resumeWaiting: resumeHere(snapshot?.resume, tableId)?.state === "waiting",
    submitName,
    closeGate,
    reopenWaiting: () => setGate("waiting"),
    respondToJoin,
    removeMember,
    snapshot,
  };
}
