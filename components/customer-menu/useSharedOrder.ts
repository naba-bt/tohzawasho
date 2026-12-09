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
import type { BasketRow } from "@/lib/sessions/basket";
import type { RecordedVisitAnswer } from "@/lib/sessions/visit";
import type { MenuItem } from "@/lib/types/menu";
import { priceSummary } from "./price";
import {
  callApi as requestApi,
  type ApiResult,
  explain,
  firstOrderNotice,
  isAtTable,
  resumeHere,
  takeBackWords,
} from "./tableSessionApi";
import { addDish, newRequestKey } from "./addFlow";
import { browserDishStore, clearPending, dishFate, loadPending, savePending, settleAfterAdd } from "./pendingDish";
import { browserSendStorage, hasUnsettledSend, runSend, settleEarlierSend, type SendOutcome } from "./sendFlow";
import { alreadyAsked, askForPlace, placeNow } from "./seatFlow";
import { useTableSession, type SessionSnapshot } from "./useTableSession";
import { MAX_QTY, cleanNote, type OrderList, type PricedLine } from "./useOrderList";

// `key` is the add request's key, made when the dish is tapped and kept with it: a repeat of the same add after a
// reload or a lost answer cannot put the dish on the list twice.
type Pending = { itemId: string; size: string | null; qty: number; note: string | null; key: string; toGo?: true };

/** The question the screen is asking this guest, or null. */
// "newGroup": the group at the table has finished eating, so the phone is asked whether it is a new group (plan next-party 3.2).
// "stale": the order there is a draft nobody has touched for a while, so the phone is asked whether it is with them or new here.
export type Gate = "name" | "join" | "newGroup" | "stale" | "waiting" | "declined" | null;

export type SharedOrder = OrderList & {
  /** The guest's place at the table: none yet, waiting to be let in, or at the table. */
  access: "unknown" | "none" | "waiting" | "declined" | "member";
  gate: Gate;
  gateError: string | null;
  /** The name of the person who started the order at this table, for the join screens (null when not known). */
  captainName: string | null;
  /** With the "stale" screen: how many minutes the draft there has been left alone. */
  staleMinutes: number | null;
  busy: boolean;
  /** The closed table this browser could continue, when the owner may be asked. */
  canResume: boolean;
  /** This table's own resume request is waiting for the owner. */
  resumeWaiting: boolean;
  /** The visit this tab was in ended (paid, written off, closed): the screen thanks the guests and leaves the table. */
  visitEnded: RecordedVisitAnswer | null;
  /** `choice`: on the "New at Table X?" screen, Yes starts a group of its own and No asks to join the group there; on the
   *  left-behind-draft screen "newHere" asks the owner to give this phone the table, and "join" asks to join the group. */
  submitName: (name: string, choice?: "newGroup" | "join" | "newHere") => Promise<void>;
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
  const [gate, setGate] = useState<Gate>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  // Who started the order this phone is about to ask to join: told with "already has an order", then by the visitor view.
  const [joinCaptain, setJoinCaptain] = useState<string | null>(null);
  // How long the draft this phone is about to ask to join has been left alone (null: it is not left behind).
  const [joinStale, setJoinStale] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [ackDeclined, setAckDeclined] = useState(false);
  // The rows as this phone shows them, until the server's answer replaces them.
  const [overlay, setOverlay] = useState<{ base: SessionSnapshot | null; rows: BasketRow[] } | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const sendingRef = useRef(false);
  // Some dishes cannot be ordered: the guest is asked whether to send the others.
  const [sendChoice, setSendChoice] = useState<{ sendable: number; unavailable: number } | null>(null);
  // The key of a send whose answer was lost is kept here until the server says what became of it.
  const storage = useMemo(() => browserSendStorage(tableId), [tableId]);
  const [unsettled, setUnsettled] = useState(() => hasUnsettledSend(storage));
  const pending = useRef<Pending | null>(null);
  // The dish tapped before admission is also kept in this tab's session storage, so a reload while the guest waits for
  // the owner does not lose it (audit F12). `holdDish(null)` forgets it in both places. When it is handed over to be added,
  // only the copy in memory goes: the stored one stays until the add's outcome is known (settleAfterAdd).
  const holdDish = useCallback(
    (dish: Pending | null) => {
      pending.current = dish;
      if (dish) savePending(browserDishStore(), tableId, { ...dish, at: Date.now() });
      else clearPending(browserDishStore(), tableId);
    },
    [tableId],
  );
  useEffect(() => {
    // Restored once per table when the page opens. The first answer from the server then decides what becomes of it.
    const kept = loadPending(browserDishStore(), tableId, Date.now());
    if (kept && !pending.current) {
      pending.current = { itemId: kept.itemId, size: kept.size, qty: kept.qty, note: kept.note, key: kept.key, ...(kept.toGo ? { toGo: true as const } : {}) };
    }
  }, [tableId]);
  const tmpCount = useRef(0);
  // Rows shown before the server gave them an id, and the id it gave.
  const realIds = useRef(new Map<string, string>());

  const addNowRef = useRef<(p: Pending, handOff?: boolean) => void>(() => {});
  // The same rows as `overlay`, readable straight away by a second tap that comes before the next render.
  const overlayRef = useRef<{ base: SessionSnapshot | null; rows: BasketRow[] } | null>(null);

  const { snapshot, snapshotRef, refresh, run, hasEnded, visitEnded } = useTableSession(enabled, tableId, (before, after) => {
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
        toast(firstOrderNotice(after.view.lastFirstOrder) ?? firstOrderNotice("expired")!, { duration: 8000 });
      }
    }
    if (pending.current) {
      const fate = dishFate(after, tableId, before === null);
      if (fate === "add") {
        const p = pending.current;
        pending.current = null; // not added twice by the next answer; the stored copy waits for the outcome
        addNowRef.current(p, true);
      } else if (fate === "forget") holdDish(null);
    }
  });

  // Every call to the table from here goes through this. Once the visit this tab was in has ended (plan next-party 3.8),
  // nothing more is sent, not even a tap in the instant before the thank-you covers the screen, or a change still
  // waiting its turn in `run`: it is refused here, as the server would refuse it (the table's session is closed).
  const callApi = (...args: Parameters<typeof requestApi>): Promise<ApiResult> =>
    hasEnded() ? Promise.resolve({ ok: false, status: 0, reason: "visit_ended" }) : requestApi(args[0], args[1], args[2], tableId);

  const itemsById = useMemo(() => new Map(menuItems.map((i) => [i.id, i])), [menuItems]);
  const view = snapshot?.view;
  // Admitted at the table on screen. A member of another table sees none of its list here, and none of
  // the changes below reach it: its cookie would otherwise write to that table from this menu.
  const member = view?.state === "member" && isAtTable(view, tableId) ? view : null;
  const serverRows = member ? snapshot?.basket?.rows : undefined;
  const rows = overlay && overlay.base === snapshot ? overlay.rows : (serverRows ?? []);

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
    setSendChoice(null);
  };
  const tell = (reason: string | undefined) => toast.error(explain(reason));

  // A change is refused up front, not shown and then taken back: the server would refuse it anyway.
  const refused = (): boolean => {
    const now = hereNow();
    if (!now) return true;
    if (now.view.state === "member" && now.view.paying) {
      tell("settling");
      return true;
    }
    return false;
  };

  // `removeAll`: take the whole row off the list ("Clear"), whatever its quantity is by now. Otherwise the change is a
  // STEP from what this phone shows (audit F03): "one more" asks the server for one more of what it has now, so two
  // screens that each press it make two more, instead of the second one setting the total it worked out from an old copy.
  const changeQty = (id: string, qty: number, removeAll = false) => {
    if (refused()) return;
    const rowsNow = currentRows();
    const row = rowsNow.find((r) => r.id === id);
    if (!row) return;
    const quantity = Math.min(MAX_QTY, Math.floor(qty));
    if (quantity === row.quantity && !removeAll) return;
    showRows(quantity <= 0 ? rowsNow.filter((r) => r.id !== id) : rowsNow.map((r) => (r.id === id ? { ...r, quantity } : r)));
    const step = Math.max(-MAX_QTY, Math.min(MAX_QTY, quantity - row.quantity));
    void run(async () => {
      const real = realIds.current.get(id) ?? id;
      if (real.startsWith("tmp-")) return; // its own add did not go through
      const result =
        removeAll
          ? await callApi(`/api/table-session/basket/${real}`, "DELETE")
          : await callApi(`/api/table-session/basket/${real}`, "PATCH", { delta: step });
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

  // Moves `pieces` of a row to take away (`toGo` true) or back to eat here. They join a row of the same dish, size and note
  // on that side when this guest has one (so the list never shows two identical Takeaway rows), else they become a row of
  // their own, shown at once under a temporary id that takes its real one from the answer. The server does it in one step;
  // the snapshot that follows is what stays.
  const movePieces = (id: string, toGo: boolean, pieces: number) => {
    if (refused()) return;
    const rowsNow = currentRows();
    const row = rowsNow.find((r) => r.id === id);
    const n = Math.floor(pieces);
    if (!row || n < 1 || n > row.quantity || (row.toGo === true) === toGo) return;
    const twin = rowsNow.find(
      (r) =>
        r.id !== id &&
        r.mine &&
        r.menuItemId === row.menuItemId &&
        r.sizeId === row.sizeId &&
        r.note === row.note &&
        (r.toGo === true) === toGo &&
        r.quantity + n <= MAX_QTY,
    );
    const whole = n === row.quantity;
    if (!twin && !whole && rowsNow.length >= 30) return void tell("list_full");
    const made = !twin && !whole ? `tmp-${++tmpCount.current}` : null;
    const mark = (r: BasketRow): BasketRow => {
      const next: BasketRow = { ...r };
      if (toGo) next.toGo = true;
      else delete next.toGo;
      return next;
    };
    showRows(
      rowsNow.flatMap((r): BasketRow[] => {
        if (r.id === id) {
          if (twin) return whole ? [] : [{ ...r, quantity: r.quantity - n }];
          if (whole) return [mark(r)];
          return [{ ...r, quantity: r.quantity - n }, mark({ ...r, id: made!, version: 0, quantity: n })];
        }
        return twin && r.id === twin.id ? [{ ...r, quantity: r.quantity + n }] : [r];
      }),
    );
    void run(async () => {
      const real = realIds.current.get(id) ?? id;
      if (real.startsWith("tmp-")) return; // its own add did not go through
      const result = await callApi(`/api/table-session/basket/${real}`, "PATCH", { move: { toGo, pieces: n } });
      if (!result.ok) return tell(result.reason);
      if (made && typeof result.movedRowId === "string") realIds.current.set(made, result.movedRowId);
    });
  };

  // `handOff`: a dish kept from before the guest was let in. It is always added with its own key (never turned into "one
  // more" on a line that is already there), so that repeating it after a reload or a lost answer cannot add it twice.
  const addNow = (p: Pending, handOff = false) => {
    const now = hereNow();
    if (!now || now.view.state !== "member") return;
    // A refusal that does not depend on the connection ends the dish's story; the guest is told, so it is forgotten.
    const refuse = (reason: string) => {
      if (handOff) clearPending(browserDishStore(), tableId);
      tell(reason);
    };
    const item = itemsById.get(p.itemId);
    const sizeName = p.size ?? item?.sizes[0];
    const sizeId = item && sizeName ? item.sizeIds?.[sizeName.toLowerCase()] : undefined;
    if (!item || !sizeName || !sizeId) return refuse("dish_unavailable");
    const note = cleanNote(p.note);
    const rowsNow = currentRows();
    // The same dish, size and note again is one more on the guest's own line, not a new row. A dish to go and the same dish
    // eaten here are two lines, so each keeps its own count.
    const toGo = p.toGo === true;
    const same = handOff
      ? undefined
      : rowsNow.find((r) => r.mine && r.menuItemId === item.id && r.sizeId === sizeId && r.note === note && (r.toGo === true) === toGo);
    if (same) return changeQty(same.id, same.quantity + p.qty);
    if (rowsNow.length >= 30) return refuse("list_full");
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
        ...(toGo ? { toGo: true as const } : {}),
        addedBy: { guestNumber: now.view.you.guestNumber, nickname: now.view.you.nickname },
        mine: true,
        canEdit: true,
        available: true,
      },
    ]);
    void run(async () => {
      // One key for this press: if the answer is lost, the same request is sent again and cannot add the dish twice.
      const result = await addDish({
        post: (body) => callApi("/api/table-session/basket", "POST", body),
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        body: { menuItemId: item.id, sizeId, quantity, note, ...(toGo ? { toGo: true as const } : {}) },
        requestKey: p.key,
      });
      if (handOff) settleAfterAdd(browserDishStore(), tableId, p.key, result, Date.now());
      if (result.ok) realIds.current.set(tmp, String(result.rowId));
      else tell(result.reason);
    });
  };
  useEffect(() => {
    addNowRef.current = addNow;
  });

  const add = useCallback(
    (itemId: string, size: string | null, qty = 1, note: string | null = null, toGo = false) => {
      const p: Pending = { itemId, size, qty, note, key: newRequestKey(), ...(toGo ? { toGo: true as const } : {}) };
      // The guest adds this dish again themselves: a kept copy of the same dish, whose answer was never known, is not repeated too.
      const kept = loadPending(browserDishStore(), tableId, Date.now());
      if (kept && kept.itemId === itemId && kept.size === size && (kept.note ?? null) === (note ?? null) && (kept.toGo === true) === toGo) {
        clearPending(browserDishStore(), tableId);
      }
      const go = (now: SessionSnapshot | null) => {
        if (isAtTable(now?.view, tableId)) {
          // Their group is paying: nothing more goes on the list; the staff add it to the bill (plan next-party 3.3, D31).
          if (now?.view.state === "member" && now.view.paying) return void tell("settling");
          return addNowRef.current(p);
        }
        holdDish(p);
        setGateError(null);
        // Someone who asked to join is waiting, or was told no (or got no answer) and may ask again; anyone
        // else is asked for a name.
        setGate(now?.view.state === "visitor" ? (now.view.waiting ? "waiting" : "declined") : "name");
      };
      if (snapshotRef.current) go(snapshotRef.current);
      else void refresh().then(go); // the first answer has not arrived yet
    },
    [refresh, snapshotRef, tableId, holdDish],
  );

  // What a press of Send did, in words and toasts. `firstOrder`: the table was not open yet, so the owner confirms.
  const applyOutcome = (outcome: SendOutcome | null, firstOrder: boolean) => {
    setUnsettled(hasUnsettledSend(storage));
    if (!outcome) return;
    switch (outcome.kind) {
      case "sent": {
        const left =
          outcome.leftOut > 0
            ? ` ${outcome.leftOut} ${outcome.leftOut === 1 ? "dish that cannot" : "dishes that cannot"} be ordered right now stayed on your list.`
            : "";
        if (outcome.recovered) {
          toast(
            outcome.waiting
              ? "Your order was saved and is waiting for the owner. The reply was lost on the way."
              : "Your order was sent. The reply was lost on the way, but it went through.",
            { duration: 7000 },
          );
        } else if (outcome.replayed) toast("That order was already sent.", { duration: 5000 });
        else if (typeof outcome.undoSeconds === "number") toast(`Sent. You can take it back for ${outcome.undoSeconds} seconds.${left}`, { duration: 5000 });
        else if (firstOrder) toast(`Staff will confirm your table in a moment. Your order is saved.${left}`, { duration: 6000 });
        else toast(`The owner will confirm this order in a moment.${left}`, { duration: 6000 });
        if (outcome.note) toast(outcome.note, { duration: 7000 });
        return;
      }
      case "choose":
        return setSendChoice({ sendable: outcome.sendable, unavailable: outcome.unavailable });
      case "settled":
        if (outcome.message) toast(outcome.message, { duration: 6000 });
        return;
      case "changed":
      case "error":
        return setSendError(outcome.message);
    }
  };
  const settleRef = useRef<() => void>(() => {});
  useEffect(() => {
    settleRef.current = () => void run(async () => applyOutcome(await settleEarlierSend(callApi, storage), false));
  });
  // A send whose answer was lost is settled as soon as this phone is at its table again (a reload, a new
  // connection): the server is only asked what became of it.
  const atTable = Boolean(member);
  useEffect(() => {
    if (!atTable) return;
    const settle = () => {
      if (hasUnsettledSend(storage) && !sendingRef.current) settleRef.current();
    };
    settle();
    window.addEventListener("online", settle);
    return () => window.removeEventListener("online", settle);
  }, [atTable, storage]);

  // Sends the list the guest reviewed (see sendFlow.ts). Their own changes go through first, so every row has
  // the server's id; rows another guest changed or added since they looked are not sent: the difference is said.
  const send = (options?: { skipUnavailable?: boolean }) => {
    if (sendingRef.current || !hereNow()) return;
    sendingRef.current = true;
    setSending(true);
    setSendError(null);
    setSendChoice(null);
    // Before the table is open the send is its first order, which the owner confirms.
    const atSend = hereNow()?.view;
    const firstOrder = atSend?.state === "member" && atSend.status !== "open";
    const seen = currentRows();
    // the tax and service rates on screen with this list (audit F06)
    const ratesSeen = hereNow()?.basket?.rates;
    void run(async () => {
      try {
        const reviewed = seen.flatMap((row) => {
          const id = realIds.current.get(row.id) ?? row.id;
          // A dish this phone added that the server never took (its own add was refused, and said so) was never on the list.
          return id.startsWith("tmp-") ? [] : [{ id, quantity: row.quantity, note: row.note, unitPrice: row.unitPrice }];
        });
        applyOutcome(await runSend({ api: callApi, storage, reviewed, rates: ratesSeen, skipUnavailable: options?.skipUnavailable === true }), firstOrder);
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
      ...(row.toGo ? { toGo: true as const } : {}),
      item,
      unitPrice: row.unitPrice,
      soldOut,
      sizeGone,
      addedBy: row.addedBy,
      mine: row.mine,
      editable: row.canEdit,
    };
  });
  const count = lines.reduce((sum, l) => sum + (l.soldOut ? 0 : l.qty), 0);
  const total = lines.reduce((sum, l) => sum + (l.soldOut ? 0 : l.qty * l.unitPrice), 0);
  const qtyByItem = new Map<string, number>();
  for (const l of lines) if (l.mine) qtyByItem.set(l.itemId, (qtyByItem.get(l.itemId) ?? 0) + l.qty);

  const clear = () => {
    if (refused()) return;
    for (const row of currentRows()) if (row.canEdit) changeQty(row.id, 0, true);
  };

  const access: SharedOrder["access"] = !snapshot
    ? "unknown"
    : snapshot.view.state === "member"
      ? member
        ? "member"
        : "none"
      : snapshot.view.state === "visitor"
        ? snapshot.view.waiting
          ? "waiting"
          : "declined"
        : resumeHere(snapshot.resume, tableId)?.state === "waiting"
          ? "waiting"
          : "none";

  const submitName = async (rawName: string, choice?: "newGroup" | "join" | "newHere") => {
    const nickname = rawName.trim();
    if (!token || !nickname) return setGateError(explain("bad_name"));
    setBusy(true);
    setGateError(null);
    const canResume = resumeHere(snapshotRef.current?.resume, tableId)?.state === "can_resume";
    const start = () => askForPlace(callApi, token, "draft", nickname, choice === "newGroup");
    let result = canResume
      ? await callApi("/api/table-session/resume", "POST", { nickname, tableId })
      : gate === "join" || gate === "stale" || choice === "join" || choice === "newHere" || access === "declined"
        ? await askForPlace(callApi, token, "join", nickname, false, choice === "newHere")
        : await start();
    // If the session ended since the guest was told no, start a new draft instead of asking to join.
    if (!result.ok && result.reason === "no_session") result = await start();
    if (!result.ok && result.reason === "session_exists") {
      // Someone is already ordering here: the same name is used to ask to join.
      setBusy(false);
      setJoinCaptain(typeof result.captainName === "string" ? result.captainName : null);
      // The draft there was left alone for a while (decided on the server): ask "with them, or new here?".
      const stale = typeof result.staleMinutes === "number" ? result.staleMinutes : null;
      setJoinStale(stale);
      // The group there has finished eating (decided on the server): ask "New at Table X?" instead of "ask to join".
      setGate(result.allServed === true && choice !== "newGroup" ? "newGroup" : stale !== null ? "stale" : "join");
      return;
    }
    if (!result.ok && alreadyAsked(result.reason)) {
      // An earlier try went through but its answer was lost, or another tab got here first.
      // Look again; the normal apply step adds any pending dish once.
      const next = await refresh();
      setBusy(false);
      const place = placeNow(next?.view, tableId);
      if (place) {
        setAckDeclined(false);
        setGate(place === "waiting" ? "waiting" : null);
      } else {
        setGateError(explain(result.reason));
      }
      return;
    }
    if (!result.ok) {
      setBusy(false);
      setGateError(explain(result.reason));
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
    if (access !== "waiting") holdDish(null);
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
    access === "member"
      ? null
      : gate === "waiting" && access !== "waiting" ? (declinedNow ? "declined" : null) : (gate ?? (declinedNow ? "declined" : null));

  return {
    lines,
    count,
    total,
    rates: member ? snapshot?.basket?.rates : undefined,
    qtyByItem,
    add,
    setQty: changeQty,
    setNote: changeNote,
    movePieces,
    clear,
    shared: member
      ? {
          youGuestNumber,
          isCaptain,
          members: member.members,
          removeMember,
          status: member.status,
          paying: member.paying,
          rounds: snapshot?.order?.rounds ?? [],
          sentTotal: snapshot?.order?.total ?? null,
          sentSubtotal: snapshot?.order?.subtotal ?? null,
          dishFor: (id: string) => {
            const dish = itemsById.get(id);
            return dish ? { image: dish.image, kind: dish.kind === "drink" ? "drink" : "food", sized: dish.sizes.length > 1 } : null;
          },
          canSend: member.you.canSend,
          // Why the last first order did not go ahead, shown on the list until the next Send (plan next-party 3.5).
          notice: member.status === "draft" ? firstOrderNotice(member.lastFirstOrder) : null,
          sending,
          sendError,
          sendChoice,
          dismissSendChoice: () => setSendChoice(null),
          sendUnsettled: unsettled,
          send,
          undoRound,
          cancelLine,
        }
      : undefined,
    access,
    gate: shownGate,
    gateError,
    captainName: (snapshot?.view.state === "visitor" ? snapshot.view.captainName : null) ?? joinCaptain,
    staleMinutes: joinStale,
    busy,
    canResume: resumeHere(snapshot?.resume, tableId)?.state === "can_resume",
    resumeWaiting: resumeHere(snapshot?.resume, tableId)?.state === "waiting",
    submitName,
    closeGate,
    reopenWaiting: () => setGate("waiting"),
    respondToJoin,
    removeMember,
    snapshot,
    visitEnded,
  };
}
