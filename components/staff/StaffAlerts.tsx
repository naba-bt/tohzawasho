"use client";

// The staff app's alert centre (plan "staff notifications", 5.1 and 5.2: findings A1 to A4, B1, B2, C1, C2). Mounted once
// in the dashboard layout, so it works on EVERY staff page, not only on Orders:
//
// - reads what is waiting (/api/staff/attention) when the page opens, on every live signal of the tab's shared stream,
//   every 15 seconds, and when the screen comes back;
// - rings for an item it has not seen before (by id, so a missed live signal still rings at the next read): the
//   request sound when something needs the owner's answer, the order sound for a new order. A request rings again every
//   60 seconds until someone taps its card or answers it, at most 3 more times (useAlarm);
// - on a page other than Orders, shows a card at the top right, under the bell, with Open; a request's toast stays until it is answered;
// - counts what is waiting for the bell, the one count (the sidebar has none): requests until answered, new orders
//   until seen on Orders;
// - turns sound on with any tap anywhere, and tells the "Sound is off" bar when it cannot play.
//
// The kitchen and the bar keep their station screen's own queue and ringing; for them this only handles the sound.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { BellRing, ChefHat, ConciergeBell, X } from "lucide-react";
import { useAuthProfile } from "@/components/AuthProvider";
import { subscribeStaffStream } from "@/lib/client/staff-stream";
import { readStaff } from "@/lib/client/staff-read";
import { useAlarm } from "@/lib/hooks/useAlarm";
import type { AttentionItem } from "@/lib/staff/attention";
import { isManagerRole } from "@/lib/types/order";
import type { AlarmItem } from "@/lib/utils/alarm";
import { KIND_LABEL, arrivals, badgeCount, latestReads, needsSomeone, ringFor } from "@/lib/utils/attention";
import {
  getSoundState,
  installSoundUnlock,
  onSoundStateChange,
  playCallSound,
  playNewOrderSound,
  playRequestSound,
  type SoundState,
} from "@/lib/utils/notification-sound";

const REFRESH_MS = 15_000;
const COALESCE_MS = 400;
const NEW_ORDER_TOAST_MS = 8_000;
const ORDERS_PATH = "/owner-dashboard/order";
/** The Orders page listens for this to switch to its Requests tab when the bell or a toast opens a request. */
export const OPEN_REQUESTS_EVENT = "tzs:open-requests";

const ALARM_SOUNDS = { order: playNewOrderSound, request: playRequestSound, call: playCallSound };
// A call is answered where the Calls strip is, on the Orders page itself; a request on its Requests tab.
const opensRequests = (item: AttentionItem) => item.kind !== "new_order" && item.kind !== "waiter_call";

type StaffAlertsValue = {
  /** What is waiting now (empty for the kitchen and the bar). */
  items: AttentionItem[];
  /** The number on the bell. */
  count: number;
  /** Requests that still ring (not tapped yet). */
  unacknowledged: ReadonlySet<string>;
  /** Stop a request's repeating ring (its card was tapped). */
  acknowledge: (...ids: string[]) => void;
  /** Open what an item is about: the Orders page, on the Requests tab for a request. */
  open: (item?: AttentionItem) => void;
  /** New orders are counted until they are seen; the bell marks the ones its list shows. */
  markOrdersSeen: (shown: AttentionItem[]) => void;
  /** Read what is waiting again now (after answering a call, for example). */
  refresh: () => void;
  sound: SoundState;
  /** Whether this person gets the item list (the owner and waiters). */
  listsItems: boolean;
};

const StaffAlertsContext = createContext<StaffAlertsValue | null>(null);

/** The alert centre's state. Outside the staff app (no provider) it is empty and does nothing. */
export function useStaffAlerts(): StaffAlertsValue {
  return useContext(StaffAlertsContext) ?? EMPTY;
}

const EMPTY: StaffAlertsValue = {
  items: [],
  count: 0,
  unacknowledged: new Set(),
  acknowledge: () => {},
  open: () => {},
  markOrdersSeen: () => {},
  refresh: () => {},
  sound: "off",
  listsItems: false,
};

export function StaffAlertsProvider({ children }: { children: React.ReactNode }) {
  const { profile } = useAuthProfile();
  const role = profile?.role;
  const listsItems = isManagerRole(role) || role === "waiter";
  const userId = profile?.id ?? null;
  const pathname = usePathname();
  const router = useRouter();
  const onOrders = pathname?.startsWith(ORDERS_PATH) ?? false;

  // --- sound: on with any tap anywhere, and checked when the screen comes back ---
  const [sound, setSound] = useState<SoundState>(() => getSoundState());
  useEffect(() => {
    const unwatch = onSoundStateChange(setSound);
    const stop = installSoundUnlock(); // checks the state at once, which tells the watcher above
    return () => {
      stop();
      unwatch();
    };
  }, []);

  // --- what is waiting ---
  const [items, setItems] = useState<AttentionItem[]>([]);
  const known = useRef<Set<string> | null>(null);
  const toastIds = useRef<Set<string>>(new Set());
  const [seenOrders, setSeenOrders] = useState<Set<string>>(() => new Set());
  // New orders count until seen: on the Orders page (every read while it is open), or in the bell's list.
  const markSeen = useCallback((list: AttentionItem[]) => {
    setSeenOrders((before) => {
      const orders = list.filter((item) => item.kind === "new_order" && !before.has(item.id));
      if (orders.length === 0) return before;
      const after = new Set(before);
      for (const item of orders) after.add(item.id);
      return after;
    });
  }, []);
  const onOrdersRef = useRef(onOrders);
  useEffect(() => {
    onOrdersRef.current = onOrders;
  }, [onOrders]);

  const open = useCallback(
    (item?: AttentionItem) => {
      const toRequests = item ? opensRequests(item) : false;
      if (item) toast.dismiss(`alert:${item.id}`);
      if (onOrdersRef.current) {
        if (toRequests) window.dispatchEvent(new CustomEvent(OPEN_REQUESTS_EVENT));
        return;
      }
      router.push(toRequests ? `${ORDERS_PATH}?view=requests` : ORDERS_PATH);
    },
    [router],
  );
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  // Applies one read's answer: what is waiting, what rings, the toasts.
  const apply = useCallback((next: AttentionItem[]) => {
    const fresh = arrivals(known.current, next);
    known.current = new Set(next.map((item) => item.id));
    setItems(next);
    if (onOrdersRef.current) markSeen(next);
    // A toast for what is gone (answered, or no longer new) or that someone is already on the way to is taken away.
    const stillUp = new Set(next.filter((item) => item.kind === "new_order" || needsSomeone(item)).map((item) => item.id));
    for (const id of toastIds.current) {
      if (!stillUp.has(id)) {
        toast.dismiss(`alert:${id}`);
        toastIds.current.delete(id);
      }
    }
    const ring = ringFor(fresh);
    if (ring === "call") playCallSound();
    else if (ring === "request") playRequestSound();
    else if (ring === "order") playNewOrderSound();
    // On the Orders page the screen itself shows what arrived; elsewhere a small toast says it.
    if (!onOrdersRef.current) {
      for (const item of fresh.filter((f) => stillUp.has(f.id))) {
        toastIds.current.add(item.id);
        toast.custom((t) => <AlertToast item={item} visible={t.visible} onOpen={() => openRef.current(item)} onClose={() => toast.dismiss(t.id)} />, {
          id: `alert:${item.id}`,
          duration: item.kind === "new_order" ? NEW_ORDER_TOAST_MS : Infinity,
          // Top right, just under the bell (the card's own top margin puts it below the header), so the card and the
          // bell it belongs to are together. The bell itself stays uncovered.
          position: "top-right",
        });
      }
    }
  }, [markSeen]);
  const applyRef = useRef(apply);
  useEffect(() => {
    applyRef.current = apply;
  }, [apply]);
  // The running effect's read, for refresh() in the context: it goes through the same newest-answer-only guard.
  const runRead = useRef<() => void>(() => {});

  useEffect(() => {
    if (!listsItems) return;
    known.current = null; // a new person or role: the first read only records what is there
    // Reads overlap (poll, live signals, focus); only the newest answer is applied, and none once this stops.
    const reads = latestReads(
      async () => {
        const called = await readStaff<{ success: boolean; items?: AttentionItem[] }>("/api/staff/attention");
        return called.ok && called.value.success && called.value.items ? called.value.items : null;
      },
      (next) => applyRef.current(next),
    );
    const refresh = () => void reads.run();
    runRead.current = refresh;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const soon = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        refresh();
      }, COALESCE_MS);
    };
    const first = setTimeout(refresh, 0);
    const poll = setInterval(refresh, REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") soon();
    };
    window.addEventListener("focus", soon);
    window.addEventListener("online", soon);
    document.addEventListener("visibilitychange", onVisible);
    const unsubscribe = subscribeStaffStream(() => soon());
    return () => {
      if (timer) clearTimeout(timer);
      clearTimeout(first);
      clearInterval(poll);
      window.removeEventListener("focus", soon);
      window.removeEventListener("online", soon);
      document.removeEventListener("visibilitychange", onVisible);
      unsubscribe();
      reads.stop();
      runRead.current = () => {};
    };
  }, [listsItems, userId]);

  // --- a request or a call rings again every 60 s until it is tapped or answered (at most 3 more times) ---
  const waiting = useMemo(
    (): AlarmItem[] =>
      items.filter(needsSomeone).map((item) => ({ id: item.id, kind: item.kind === "waiter_call" ? "call" : "request" })),
    [items],
  );
  const alarm = useAlarm(waiting, ALARM_SOUNDS);
  const unacknowledged = useMemo(() => new Set(alarm.unacknowledged.map((i) => i.id)), [alarm.unacknowledged]);

  const markOrdersSeen = markSeen;
  // On the Orders page every new order is in front of the person: the count is the requests only.
  const count = onOrders ? items.filter(needsSomeone).length : badgeCount(items, seenOrders);
  const refreshNow = useCallback(() => runRead.current(), []);

  const value = useMemo<StaffAlertsValue>(
    () => ({
      items,
      count,
      unacknowledged,
      acknowledge: alarm.acknowledge,
      open,
      markOrdersSeen,
      refresh: refreshNow,
      sound,
      listsItems,
    }),
    [items, count, unacknowledged, alarm.acknowledge, open, markOrdersSeen, refreshNow, sound, listsItems],
  );

  return <StaffAlertsContext.Provider value={value}>{children}</StaffAlertsContext.Provider>;
}

// One alert, as a card at the top right under the bell: "Table 5 · First order", Open, and a close button.
function AlertToast({ item, visible, onOpen, onClose }: { item: AttentionItem; visible: boolean; onOpen: () => void; onClose: () => void }) {
  const request = item.kind !== "new_order";
  const Icon = item.kind === "waiter_call" ? ConciergeBell : request ? BellRing : ChefHat;
  return (
    <div
      role="status"
      className={`pointer-events-auto mt-14 flex w-96 max-w-[calc(100vw-2rem)] items-center gap-3 rounded-2xl border border-copper-200 bg-white p-3.5 shadow-[0_10px_32px_rgba(94,59,30,0.22)] transition-all duration-200 ${
        visible ? "translate-y-0 opacity-100" : "-translate-y-2 opacity-0"
      }`}
    >
      <span className={`flex size-9 shrink-0 items-center justify-center rounded-full ${request ? "bg-copper-100 text-primary-ink" : "bg-stone-100 text-stone-700"}`}>
        <Icon className="size-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-text">Table {item.table}</span>
        <span className="block truncate text-sm text-stone-600">{KIND_LABEL[item.kind]}</span>
      </span>
      <button
        type="button"
        onClick={onOpen}
        className="h-9 shrink-0 rounded-lg bg-primary-strong px-3 text-sm font-semibold text-white active:bg-copper-800"
      >
        Open
      </button>
      <button type="button" onClick={onClose} aria-label="Close" className="flex size-9 shrink-0 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100">
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );
}
