"use client";

// The staff app's alert centre (plan "staff notifications", 5.1 and 5.2: findings A1 to A4, B1, B2, C1, C2). Mounted once
// in the dashboard layout, so it works on EVERY staff page, not only on Orders:
//
// - reads what is waiting (/api/staff/attention) when the page opens, on every live signal of the tab's shared stream,
//   every 15 seconds, and when the screen comes back;
// - rings for an item it has not seen before (by id, so a missed live signal still rings at the next read): the
//   request sound when something needs the owner's answer, the order sound for a new order. A request rings again every
//   60 seconds until someone taps its card or answers it, at most 3 more times (useAlarm);
// - on a page other than Orders, shows ONE card at the top right, under the bell, listing what arrived (the newest
//   first, three at most, then "and N more"), each with Open; a request stays on it until it is answered, a new order
//   for 8 seconds. A call is left off it on a page that lists the calls itself (WaiterCallsPanel, on Tables);
// - counts what is waiting for the bell, the one count (the sidebar has none): requests until answered, new orders
//   until seen on Orders;
// - loads the page again when the restaurant's plan has changed, so a screen left open does not stay on a page the new plan
//   does not have (the page sends the person on), and shows the ones it does;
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
import { KIND_LABEL, arrivals, badgeCount, latestReads, needsSomeone, ringFor, watchPlan } from "@/lib/utils/attention";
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
const STACK_ID = "staff-alerts";
const STACK_ROWS = 3;
/** The Orders page listens for this to switch to its Requests tab when the bell or a toast opens a request. */
export const OPEN_REQUESTS_EVENT = "tzs:open-requests";

const ALARM_SOUNDS = { order: playNewOrderSound, request: playRequestSound, call: playCallSound };
// A call is answered on the Orders page itself (its Requests column, or CallsStrip); a request on its Requests tab.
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
  /** The page lists the calls itself (WaiterCallsPanel) until the returned function is called: no pop-up card for them. */
  showCallsHere: () => () => void;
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
  showCallsHere: () => () => {},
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
  // What the alert card lists, the newest first. One card for all of them: a card each piled up down the screen.
  const shown = useRef<AttentionItem[]>([]);
  const drawStack = useRef<() => void>(() => {});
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

  // How many WaiterCallsPanels are on the page (none or one).
  const callsHere = useRef(0);
  const showCallsHere = useCallback(() => {
    callsHere.current += 1;
    const before = shown.current.length;
    shown.current = shown.current.filter((item) => item.kind !== "waiter_call");
    if (shown.current.length !== before) drawStack.current();
    return () => {
      callsHere.current -= 1;
    };
  }, []);

  const open = useCallback(
    (item?: AttentionItem) => {
      const toRequests = item ? opensRequests(item) : false;
      if (item) {
        shown.current = shown.current.filter((s) => s.id !== item.id);
        drawStack.current();
      }
      if (onOrdersRef.current) {
        if (toRequests) window.dispatchEvent(new CustomEvent(OPEN_REQUESTS_EVENT));
        return;
      }
      // The page lists the calls itself, at its top: stay here and show them.
      if (item?.kind === "waiter_call" && callsHere.current > 0) {
        window.scrollTo({ top: 0, behavior: "smooth" });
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

  // Draws the one alert card again with what it lists now (the same id, so it changes in place), or takes it away.
  useEffect(() => {
    drawStack.current = () => {
      const list = shown.current;
      if (list.length === 0) {
        toast.dismiss(STACK_ID);
        return;
      }
      toast.custom(
        (t) => (
          <AlertStack
            items={list}
            visible={t.visible}
            onOpen={(item) => openRef.current(item)}
            onOpenAll={() => {
              shown.current = [];
              toast.dismiss(STACK_ID);
              openRef.current(list.find(opensRequests) ?? list[0]);
            }}
            onClose={() => {
              shown.current = [];
              toast.dismiss(STACK_ID);
            }}
          />
        ),
        // Top right, just under the bell (the card's own top margin puts it below the header). It stays until each
        // item is answered, opened or closed; new orders leave it by themselves (below).
        { id: STACK_ID, duration: Infinity, position: "top-right" },
      );
    };
  }, []);

  // On the Orders page everything is on the screen itself: the card goes.
  useEffect(() => {
    if (onOrders && shown.current.length > 0) {
      shown.current = [];
      toast.dismiss(STACK_ID);
    }
  }, [onOrders]);

  // Applies one read's answer: what is waiting, what rings, the toasts.
  const apply = useCallback((next: AttentionItem[]) => {
    const fresh = arrivals(known.current, next);
    known.current = new Set(next.map((item) => item.id));
    setItems(next);
    if (onOrdersRef.current) markSeen(next);
    // A toast for what is gone (answered, or no longer new) or that someone is already on the way to is taken away.
    const stillUp = new Set(next.filter((item) => item.kind === "new_order" || needsSomeone(item)).map((item) => item.id));
    const before = shown.current.length;
    shown.current = shown.current.filter((item) => stillUp.has(item.id));
    let changed = shown.current.length !== before;
    const ring = ringFor(fresh);
    if (ring === "call") playCallSound();
    else if (ring === "request") playRequestSound();
    else if (ring === "order") playNewOrderSound();
    // On the Orders page the screen itself shows what arrived; elsewhere a small toast says it.
    if (!onOrdersRef.current) {
      const add = fresh.filter((f) => stillUp.has(f.id) && !(f.kind === "waiter_call" && callsHere.current > 0));
      if (add.length > 0) {
        shown.current = [...add.reverse(), ...shown.current];
        changed = true;
        // A new order only needs to be seen: it leaves the card after a few seconds.
        for (const item of add.filter((a) => a.kind === "new_order")) {
          setTimeout(() => {
            if (!shown.current.some((s) => s.id === item.id)) return;
            shown.current = shown.current.filter((s) => s.id !== item.id);
            drawStack.current();
          }, NEW_ORDER_TOAST_MS);
        }
      }
    }
    if (changed) drawStack.current();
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
    const seePlan = watchPlan(() => router.refresh());
    // Reads overlap (poll, live signals, focus); only the newest answer is applied, and none once this stops.
    const reads = latestReads(
      async () => {
        const called = await readStaff<{ success: boolean; items?: AttentionItem[]; plan?: string | null }>("/api/staff/attention");
        seePlan(called.ok ? called.value.plan : called.refusal?.plan);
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
  }, [listsItems, userId, router]);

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
      showCallsHere,
      refresh: refreshNow,
      sound,
      listsItems,
    }),
    [items, count, unacknowledged, alarm.acknowledge, open, markOrdersSeen, showCallsHere, refreshNow, sound, listsItems],
  );

  return <StaffAlertsContext.Provider value={value}>{children}</StaffAlertsContext.Provider>;
}

function KindIcon({ kind, className }: { kind?: AttentionItem["kind"]; className: string }) {
  if (kind === "waiter_call") return <ConciergeBell className={className} aria-hidden />;
  if (kind === "new_order") return <ChefHat className={className} aria-hidden />;
  return <BellRing className={className} aria-hidden />;
}

// What arrived, as one card at the top right under the bell. One item: "Table 5 · First order", Open and close. More:
// a heading with the count, the three newest as rows each with its own Open, "and N more", and one button to see them
// all on Orders.
function AlertStack({
  items,
  visible,
  onOpen,
  onOpenAll,
  onClose,
}: {
  items: AttentionItem[];
  visible: boolean;
  onOpen: (item: AttentionItem) => void;
  onOpenAll: () => void;
  onClose: () => void;
}) {
  const single = items.length === 1 ? items[0] : null;
  const requests = items.filter((i) => i.kind !== "new_order").length;
  const rows = items.slice(0, STACK_ROWS);
  const more = items.length - rows.length;
  return (
    <div
      role="status"
      className={`pointer-events-auto mt-14 w-96 max-w-[calc(100vw-2rem)] rounded-2xl border border-copper-200 bg-white shadow-[0_10px_32px_rgba(94,59,30,0.22)] transition-all duration-200 ${
        visible ? "translate-y-0 opacity-100" : "-translate-y-2 opacity-0"
      }`}
    >
      <div className="flex items-center gap-3 p-3.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-copper-100 text-primary-ink">
          <KindIcon kind={single?.kind} className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          {single ? (
            <>
              <span className="block truncate text-sm font-semibold text-text">Table {single.table}</span>
              <span className="block truncate text-sm text-stone-600">{KIND_LABEL[single.kind]}</span>
            </>
          ) : (
            <>
              <span className="block truncate text-sm font-semibold text-text">
                {requests === items.length ? `${items.length} requests waiting` : `${items.length} new on Orders`}
              </span>
              <span className="block truncate text-sm text-stone-600">
                {requests > 0 && requests < items.length ? `${requests} need your answer` : "Newest first"}
              </span>
            </>
          )}
        </span>
        {single && (
          <button
            type="button"
            onClick={() => onOpen(single)}
            className="h-9 shrink-0 rounded-lg bg-primary-strong px-3 text-sm font-semibold text-white active:bg-copper-800"
          >
            Open
          </button>
        )}
        <button type="button" onClick={onClose} aria-label="Close" className="flex size-9 shrink-0 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100">
          <X className="size-4" aria-hidden />
        </button>
      </div>
      {!single && (
        <>
          <ul className="divide-y divide-stone-100 border-t border-stone-100">
            {rows.map((item) => {
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(item)}
                    className="flex min-h-11 w-full items-center gap-3 px-3.5 py-2 text-left hover:bg-copper-50 focus-visible:bg-copper-50 focus-visible:outline-none"
                  >
                    <KindIcon kind={item.kind} className="size-4 shrink-0 text-stone-500" />
                    <span className="min-w-0 flex-1 truncate text-sm">
                      <span className="font-semibold text-text">Table {item.table}</span>
                      <span className="text-stone-600"> · {KIND_LABEL[item.kind]}</span>
                    </span>
                    <span className="shrink-0 text-sm font-semibold text-primary-ink">Open</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex items-center justify-between gap-3 border-t border-stone-100 px-3.5 py-2.5">
            <span className="text-sm text-stone-600">{more > 0 ? `and ${more} more` : ""}</span>
            <button
              type="button"
              onClick={onOpenAll}
              className="h-9 shrink-0 rounded-lg bg-primary-strong px-3 text-sm font-semibold text-white active:bg-copper-800"
            >
              {requests > 0 ? "See all requests" : "See orders"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
