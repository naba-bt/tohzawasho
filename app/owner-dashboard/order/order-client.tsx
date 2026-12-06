"use client";

import { Button } from "@/components/ui/shadcn-button";
import { useAuthProfile, useCan } from "@/components/AuthProvider";
import AddOrderPanel from "@/components/order/AddOrderPanel";
import ReadyToServe from "@/components/order/ReadyToServe";
import TableFilters, { billMatches, matchesFilter, type TableFilter } from "@/components/order/TableFilters";
import TableJump from "@/components/order/TableJump";
import NewTakeawayPanel from "@/components/order/takeaway/NewTakeawayPanel";
import TakeawaySection from "@/components/order/takeaway/TakeawaySection";
import { takeawayStage, useTakeaways, type Takeaway } from "@/components/order/takeaway/model";
import { useUnseenTabs } from "@/components/order/useUnseenTabs";
import TableRequests, { type RequestsState } from "@/components/requests/TableRequests";
import type { OrderNotification } from "@/components/order/OrderNotificationBanner";
import TableAccordionList from "@/components/order/TableAccordionList";
import TableGridView from "@/components/order/TableGridView";
import { OrderError } from "@/components/ui/dashboard-error";
import OrdersSkeleton from "@/components/order/OrdersSkeleton";
import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import type { getOrderPageBootstrap } from "@/lib/actions/order/actions";
import { CANT_REFRESH } from "@/lib/client/stale-build";
import { answerOrder, nextRefreshState, readStaff, type RefreshState } from "@/lib/client/staff-read";
import ConnectionBanner from "@/components/staff/ConnectionBanner";
import { OPEN_REQUESTS_EVENT } from "@/components/staff/StaffAlerts";
import { CallsStrip } from "@/components/staff/CallsStrip";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import { useWakeLock } from "@/lib/hooks/useWakeLock";
import { ShoppingBag } from "lucide-react";
import { Order, OrderRole, TableWithOrder, isManagerRole, isStationRole } from "@/lib/types/order";
import {
  playItemReadySound,
  playNewOrderSound,
  playPaymentSound,
} from "@/lib/utils/notification-sound";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";
import { REFRESH_KEEP_MS, applyOrderChange, billName, billsOf, findBill, mergeRefresh, sortTables } from "@/lib/utils/table-bills";

const FILTER_KEY = "orders:tab";
const TAB_NAMES: Record<TableFilter, true> = { all: true, serve: true, kitchen: true, pay: true, empty: true, takeaway: true };

type ActivePanel =
  | {
      mode: "add";
      tableId: string;
      tableNumber: string;
      existingOrder?: Order;
      /** A new group's order on a bill of its own, at a table that has a bill. */
      newBill?: boolean;
    }
  | { mode: "takeaway"; existing?: Takeaway }
  | null;

export type OrderPageInitialData = {
  tables: TableWithOrder[];
};

export default function OrderClient({
  initialData,
  initialRole,
  takeawayEnabled,
}: {
  /** The server switch for takeaway orders (TAKEAWAY_ENABLED), read by the page: off hides every takeaway screen. */
  takeawayEnabled: boolean;
  /** Loaded on the server; null makes the page fetch it itself. */
  initialData: OrderPageInitialData | null;
  /** The signed-in person's role as the server read it, so the first screen is already the right one. */
  initialRole?: string | null;
}) {
  const { profile } = useAuthProfile();
  // The role from the profile once it has loaded, else the one the server read. With neither, the waiter's screen: the
  // fewest buttons, so a waiter never sees the owner's (the server refuses them anyway), and the owner's appear as soon
  // as the profile says so.
  const role: OrderRole =
    (profile?.role as OrderRole | undefined) ?? (initialRole as OrderRole | null | undefined) ?? "waiter";
  // What this person may do on the page beyond their role's usual work: the owner and a restaurant admin hold both, a
  // waiter only what the owner has granted. The server checks every action again.
  const canAnswerRequests = useCan("session:answer");
  const canEditMenu = useCan("menu:edit");
  const canSetStatus = useCan("order:add-with-status");

  // For waiter/kitchen the profile already carries employer_business_id, so we
  // can start the realtime subscription before the first table fetch resolves.
  // For owners, fall back to tables[0].business_id once tables are loaded.
  const profileBusinessId = profile?.employer_business_id ?? null;
  const [tables, setTables] = useState<TableWithOrder[]>(() =>
    sortTables(initialData?.tables ?? []),
  );
  const [isLoading, setIsLoading] = useState(initialData === null);
  // A failed refresh replaces the page only before any data has loaded; after that it is a warning beside the data.
  const [refresh, setRefresh] = useState<RefreshState>({ loaded: initialData !== null, fatal: null, warning: null });
  const [activePanel, setActivePanel] = useState<ActivePanel>(null);
  // The owner's extra views (plan 9.2): both stations side by side, and the ready lines across
  // tables. Only the owner sees the switch; kitchen and bar get their own screen from page.tsx.
  const [view, setView] = useState<"tables" | "requests">("tables");
  // The table whose panel is open on a wide screen (opened by its card or from the Ready to serve list).
  const [openTableId, setOpenTableIdState] = useState<string | null>(null);
  // What had focus when a table's pop-up was opened, so closing the pop-up gives focus back to it.
  const openerRef = useRef<HTMLElement | null>(null);
  const setOpenTableId = useCallback((id: string | null) => {
    if (id) openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpenTableIdState(id);
  }, []);
  // The table a phone opens and scrolls to in its list (the wide screen's pop-up is a different thing).
  const [phoneReveal, setPhoneReveal] = useState<{ id: string; at: number } | null>(null);
  // The open tab outlives a trip to a receipt and back (taking a payment leaves the page), for this browser tab only.
  const [filter, setFilterState] = useState<TableFilter>("all");
  useEffect(() => {
    // Read after the first paint: the server cannot see this tab's storage, and the page it sent shows All.
    const saved = sessionStorage.getItem(FILTER_KEY) as TableFilter | null;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (saved && saved !== "all" && saved in TAB_NAMES) setFilterState(saved);
  }, []);
  // Which way a new tab's content slides in: from the right when the tab is further along the row, else from the left,
  // so the content moves the way the tabs do. None on the first paint (or a tab restored from storage).
  const [slideFrom, setSlideFrom] = useState<"left" | "right" | null>(null);
  const setFilter = useCallback(
    (next: TableFilter) => {
      if (next !== filter) {
        const order = Object.keys(TAB_NAMES);
        setSlideFrom(order.indexOf(next) > order.indexOf(filter) ? "right" : "left");
      }
      setFilterState(next);
      sessionStorage.setItem(FILTER_KEY, next);
    },
    [filter],
  );
  // Whoever may mark a table served (owner, restaurant admin, waiter) gets the Ready to serve list at the top of the
  // tables. The column beside the tables is for what needs an answer from the owner.
  const showServeList = useCan("order:serve");
  // Takeaway orders are taken at the counter by the owner and waiters (the kitchen and bar only cook them), and only while
  // the server switch is on.
  const canTakeaway = showServeList && takeawayEnabled;
  const takeaways = useTakeaways(canTakeaway);
  // A live event that a takeaway changed reads the list again (a moment later, so a burst of changes is one read).
  const refreshTakeaways = takeaways.refresh;
  const takeawayRefresh = useRef(refreshTakeaways);
  useEffect(() => {
    takeawayRefresh.current = refreshTakeaways;
  }, [refreshTakeaways]);
  const takeawayTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const takeawayChanged = useCallback(() => {
    if (takeawayTimer.current) clearTimeout(takeawayTimer.current);
    takeawayTimer.current = setTimeout(() => void takeawayRefresh.current(), 400);
  }, []);
  useEffect(
    () => () => {
      if (takeawayTimer.current) clearTimeout(takeawayTimer.current);
    },
    [],
  );
  // What is worth a red dot on a tab: a dish that became ready, a takeaway (or one that became ready), a table that is
  // ready to pay. The dot shows until that tab is opened (components/order/useUnseenTabs.ts).
  const unseenItems = useMemo(
    () => ({
      // Every bill at a table (a second group has its own), not only the oldest.
      serve: tables.flatMap((t) =>
        billsOf(t).flatMap((bill) =>
          bill.items
            .filter((i) => i.status === "ready")
            .map((i) => `${bill.id}:${i.line_id ?? `${i.menu_item_id}:${i.size_id}`}`),
        ),
      ),
      pay: tables.flatMap((t) => billsOf(t).filter((bill) => billMatches(bill.items, "pay")).map((bill) => `${t.id}:${bill.id}`)),
      takeaway: takeaways.takeaways.flatMap((t) => [t.id, ...(takeawayStage(t) === "ready" ? [`${t.id}:ready`] : [])]),
    }),
    [tables, takeaways.takeaways],
  );
  const unseenTabs = useUnseenTabs(unseenItems, filter, !isLoading);
  useWakeLock(); // the owner's and waiter's screen stays on while it is open (plan 9.5 rule 6)
  // What customers are asking (plan 14.5). The view stays mounted while another tab is open, so the
  // badge and the sound keep working; the tab itself shows only when customer ordering is in use.
  const [requests, setRequests] = useState<RequestsState>({ count: 0, visible: false, reachable: false });
  // Nothing left for the Guest ordering view (ordering off, no group at a table, no blocked phone): go back to the tables.
  useEffect(() => {
    if (!requests.reachable && view === "requests") setView("tables");
  }, [requests.reachable, view]);
  // The bell, a toast or a push notification opened a request: go to it in the request column beside the tables (where
  // requests are answered), once the column is there. The full Guest ordering view is only for when there is no column
  // (ordering off, a group still at a table). From another
  // page (or a new window) it comes as ?view=requests (read through Next, which knows the new address during a
  // navigation); on this page as an event, from components/staff/StaffAlerts.tsx or the service worker.
  const searchParams = useSearchParams();
  const [wantRequests, setWantRequests] = useState(() => searchParams?.get("view") === "requests");
  useEffect(() => {
    const onOpen = () => setWantRequests(true);
    // A tapped request notification, with this page already open, comes from the service worker (public/staff/sw.js).
    const onWorker = (event: MessageEvent) => {
      if (event.data?.type === OPEN_REQUESTS_EVENT) setWantRequests(true);
    };
    const worker = "serviceWorker" in navigator ? navigator.serviceWorker : null;
    window.addEventListener(OPEN_REQUESTS_EVENT, onOpen);
    worker?.addEventListener("message", onWorker);
    return () => {
      window.removeEventListener(OPEN_REQUESTS_EVENT, onOpen);
      worker?.removeEventListener("message", onWorker);
    };
  }, []);
  // Counts up each time a request is opened, so the column scrolls to it and opens (components/requests/TableRequests.tsx).
  const [requestsFocus, setRequestsFocus] = useState(0);
  if (wantRequests && requests.reachable) {
    setWantRequests(false);
    if (requests.visible) {
      setView("tables");
      setRequestsFocus((n) => n + 1);
    } else setView("requests");
  }
  // Ref to suppress self-notifications: when THIS device edits an order, the
  // realtime UPDATE fires back to us too. We skip add/cancel detection for that
  // one event so the editor doesn't get a badge for their own action.
  const suppressEditRef = useRef<{
    tableId: string;
    orderId: string;
    expiresAt: number;
  } | null>(null);
  // Same idea for orders this device is placing: its own realtime INSERT must not raise a
  // "New order" badge and sound for the person who just placed it. Set when the submit starts.
  const suppressInsertRef = useRef<{
    tableId: string;
    expiresAt: number;
  } | null>(null);
  const suppressSwitchRef = useRef<{
    orderId: string;
    expiresAt: number;
  } | null>(null);

  // Mirror of tables in a ref so realtime callbacks can read current state
  // without needing to be inside a setState updater (which must be pure).
  const tablesRef = useRef<TableWithOrder[]>([]);
  useEffect(() => {
    tablesRef.current = tables;
  }, [tables]);

  // Plays the sound for an event. What needs doing is read from the tables themselves (the Ready to serve list), so
  // no per-table history is kept.
  // The latest event, read out by screen readers (a polite live region at the end of the page), as the sound tells
  // everyone else.
  const [announcement, setAnnouncement] = useState("");
  const pushNotification = useCallback((notif: OrderNotification) => {
    setAnnouncement(notif.message);
    if (notif.sound === "new-order") playNewOrderSound();
    else if (notif.sound === "item-ready") playItemReadySound();
    else if (notif.sound === "payment") playPaymentSound();
  }, []);

  // businessId: prefer profile value (available immediately) over tables[0]
  const tablesBusinessId = useMemo(
    () => (tables.length > 0 ? tables[0].business_id : null),
    [tables],
  );
  const businessId = profileBusinessId ?? tablesBusinessId;
  // The side column exists for the people who answer requests and serve dishes; the kitchen and bar have no use for it.
  const shownTables = useMemo(() => tables.filter((t) => matchesFilter(t, filter)), [tables, filter]);
  // The column stays while guest ordering is in use, empty or not, so the page does not shift when a request arrives.
  const showAside = canAnswerRequests && requests.visible;
  // With something waiting the requests take the full width above the tables; otherwise they are a slim column beside them.
  const wide = showAside && requests.count > 0;

  // When this device last heard each bill change live (its own clock), for mergeRefresh.
  const heardAt = useRef(new Map<string, number>());
  // The refreshes are not queued (they are not Server Actions), so an older answer can arrive after a newer one.
  const answers = useRef(answerOrder());

  const fetchData = useCallback(async () => {
    const mine = answers.current.issue();
    // A plain fetch, not a Server Action: a refresh that hangs must not hold the owner's other taps behind it (#128).
    const called = await readStaff<Awaited<ReturnType<typeof getOrderPageBootstrap>>>("/api/staff/order-page");
    if (!called.ok) {
      if (answers.current.settle(mine, false)) {
        setIsLoading(false);
        setRefresh((state) => nextRefreshState(state, { ok: false, message: called.reason === "timeout" ? CANT_REFRESH : "Failed to load data" }));
      }
      return;
    }
    if (!answers.current.settle(mine, true)) return;
    setIsLoading(false);
    const result = called.value;
    if (result.success) {
      setRefresh((state) => nextRefreshState(state, { ok: true }));
      const now = Date.now();
      for (const [id, at] of heardAt.current) if (now - at >= REFRESH_KEEP_MS) heardAt.current.delete(id);
      setTables((prev) => sortTables(mergeRefresh(prev, result.tables || [], heardAt.current, now)));
    } else {
      setRefresh((state) => nextRefreshState(state, { ok: false, message: result.error ?? "Failed to fetch order page data" }));
    }
  }, []);

  // The server already supplied the first load, so only fetch when it did not.
  const hasInitialData = useRef(initialData !== null);
  useEffect(() => {
    if (hasInitialData.current) {
      hasInitialData.current = false;
      return;
    }
    fetchData();
  }, [fetchData]);

  // Background reconciliation: if any realtime event is missed due to transient
  // network/channel issues, periodic/focus fetch keeps UI state convergent.
  useEffect(() => {
    const onFocus = () => {
      fetchData();
    };

    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        fetchData();
      }
    }, 30000);

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);

    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [fetchData]);

  // Sound is turned on by the staff app's alert centre on the first tap anywhere (components/staff/StaffAlerts.tsx).

  // ── Realtime callbacks ────────────────────────────────────────────────────

  // "1", or "1 · 3:30 pm" when the table holds more than this bill, so a message names the bill it is about.
  const tableName = (table: TableWithOrder | undefined, order: Order) => {
    const number = table?.table_number ?? "?";
    return table && billsOf(table).some((b) => b.id !== order.id) ? billName(number, order.since) : number;
  };

  const handleOrderInsert = useCallback(
    (newOrder: Order) => {
      // A takeaway has no table: it is not a table's bill, so none of the table screens or alerts below apply to it.
      if (newOrder.kind === "takeaway") {
        takeawayChanged();
        return;
      }
      const table = tablesRef.current.find((t) => t.id === newOrder.table_id);
      const tableNum = tableName(table, newOrder);

      // An order placed from this device: the user already knows, so no badge or sound.
      const selfCreate = suppressInsertRef.current;
      const isSelfCreate =
        !!selfCreate &&
        selfCreate.tableId === newOrder.table_id &&
        Date.now() < selfCreate.expiresAt;
      if (isSelfCreate) suppressInsertRef.current = null;

      // Everyone else gets notified about new orders.
      if (!isSelfCreate) {
        pushNotification({
          id: `insert:${newOrder.id}:${Date.now()}`,
          message: `New order at Table ${tableNum}`,
          variant: "info" as const,
          tableId: newOrder.table_id ?? undefined,
          billId: newOrder.id,
        });
      }

      heardAt.current.set(newOrder.id, Date.now());
      setTables((prev) => sortTables(applyOrderChange(prev, newOrder)));
    },
    [pushNotification, takeawayChanged],
  );

  const handleOrderUpdate = useCallback(
    (updatedOrder: Order) => {
      if (updatedOrder.kind === "takeaway") {
        takeawayChanged();
        return;
      }
      // Read current state from ref (pure — no side effects inside setter).
      // The bill is found by its id, wherever it is now, so a move to another table is not taken for a new order.
      const targetTable = tablesRef.current.find(
        (t) => t.id === updatedOrder.table_id,
      );
      const previous = findBill(tablesRef.current, updatedOrder.id);
      const previousTableNum = previous ? tableName(previous.table, previous.bill) : "?";
      const tableNum = tableName(targetTable, updatedOrder);
      const existingOrder = previous?.bill;

      // If this UPDATE was triggered by THIS device's edit, skip add/cancel
      // detection for it — the editor already knows what they changed.
      const suppression = suppressEditRef.current;
      const isSuppressed =
        !!suppression &&
        suppression.tableId === updatedOrder.table_id &&
        suppression.orderId === updatedOrder.id &&
        Date.now() < suppression.expiresAt;
      if (isSuppressed) suppressEditRef.current = null;
      const switchSuppression = suppressSwitchRef.current;
      const isSwitchSuppressed =
        !!switchSuppression &&
        switchSuppression.orderId === updatedOrder.id &&
        Date.now() < switchSuppression.expiresAt;
      if (isSwitchSuppressed) suppressSwitchRef.current = null;

      const isTableSwitch =
        !!existingOrder &&
        existingOrder.table_id !== updatedOrder.table_id &&
        updatedOrder.payment_status !== "completed";

      if (isTableSwitch && !isSwitchSuppressed) {
        pushNotification({
          id: `switch:${updatedOrder.id}:${Date.now()}`,
          message: `Order moved from Table ${previousTableNum} to Table ${tableNum}`,
          variant: "info" as const,
          sound: "new-order" as const,
          tableId: updatedOrder.table_id ?? undefined,
          billId: updatedOrder.id,
        });
      }

      if (
        !isSuppressed &&
        !isTableSwitch &&
        existingOrder &&
        updatedOrder.payment_status === "pending"
      ) {
        const toKey = (menuItemId: string, sizeId: string) =>
          `${menuItemId}::${sizeId}`;

        const buildStats = (items: Order["items"]) => {
          const total = new Map<string, number>();
          const pending = new Map<string, number>();
          const nonPending = new Map<string, number>();
          const label = new Map<string, string>();

          for (const item of items) {
            const key = toKey(item.menu_item_id, item.size_id);
            total.set(key, (total.get(key) ?? 0) + item.quantity);
            if (item.status === "pending") {
              pending.set(key, (pending.get(key) ?? 0) + item.quantity);
            } else {
              nonPending.set(key, (nonPending.get(key) ?? 0) + item.quantity);
            }
            if (!label.has(key) || item.status === "pending") {
              label.set(
                key,
                item.size_name !== "Regular"
                  ? `${item.item_name} (${item.size_name})`
                  : item.item_name,
              );
            }
          }

          return { total, pending, nonPending, label };
        };

        const oldStats = buildStats(existingOrder.items);
        const newStats = buildStats(updatedOrder.items);
        const keys = new Set([
          ...oldStats.total.keys(),
          ...newStats.total.keys(),
          ...oldStats.pending.keys(),
          ...newStats.pending.keys(),
        ]);

        const addedItems: string[] = [];
        const reorderedItems: Array<{ itemName: string; delta: number }> = [];
        const quantityChanges: Array<{ itemName: string; delta: number }> = [];
        const cancelledItems: Array<{ itemName: string; delta: number }> = [];

        for (const key of keys) {
          const oldTotal = oldStats.total.get(key) ?? 0;
          const newTotal = newStats.total.get(key) ?? 0;
          const oldPending = oldStats.pending.get(key) ?? 0;
          const newPending = newStats.pending.get(key) ?? 0;
          const oldNonPending = oldStats.nonPending.get(key) ?? 0;
          const label = newStats.label.get(key) ?? oldStats.label.get(key);
          if (!label) continue;

          const pendingDelta = newPending - oldPending;

          if (newPending > 0 && oldTotal === 0) {
            addedItems.push(label);
            continue;
          }

          if (pendingDelta > 0 && oldNonPending > 0) {
            reorderedItems.push({ itemName: label, delta: pendingDelta });
            continue;
          }

          if (pendingDelta > 0 && oldTotal > 0 && oldNonPending === 0) {
            quantityChanges.push({ itemName: label, delta: pendingDelta });
            continue;
          }

          // Cancellation means quantity was actually removed from the order.
          // Status transitions (pending -> preparing/ready/served) should not
          // trigger cancellation notifications.
          if (pendingDelta < 0 && oldPending > 0 && newTotal < oldTotal) {
            cancelledItems.push({ itemName: label, delta: Math.abs(pendingDelta) });
          }
        }

        if (addedItems.length > 0) {
          pushNotification({
            id: `added:${updatedOrder.id}:${Date.now()}`,
            message: `Table ${tableNum}: ${addedItems.join(", ")} added to order`,
            variant: "info" as const,
            tableId: updatedOrder.table_id ?? undefined,
            billId: updatedOrder.id,
          });
        }

        if (reorderedItems.length > 0) {
          const itemNames = reorderedItems
            .map((i) => `${i.itemName} (+${i.delta})`)
            .join(", ");

          pushNotification({
            id: `reorder:${updatedOrder.id}:${Date.now()}`,
            message: `Table ${tableNum}: reordered ${itemNames}`,
            variant: "info" as const,
            tableId: updatedOrder.table_id ?? undefined,
            billId: updatedOrder.id,
          });
        }

        if (quantityChanges.length > 0) {
          const changeText = quantityChanges
            .map((c) => `${c.itemName} +${c.delta}`)
            .join(", ");

          pushNotification({
            id: `qty:${updatedOrder.id}:${Date.now()}`,
            message: `Table ${tableNum}: quantity updated (${changeText})`,
            variant: "info" as const,
            tableId: updatedOrder.table_id ?? undefined,
            billId: updatedOrder.id,
          });
        }

        if (cancelledItems.length > 0) {
          const itemNames = cancelledItems
            .map((i) => `${i.itemName} (-${i.delta})`)
            .join(", ");

          pushNotification({
            id: `cancelled:${updatedOrder.id}:${Date.now()}`,
            message: `Table ${tableNum}: ${itemNames} cancelled`,
            variant: "warning" as const,
            tableId: updatedOrder.table_id ?? undefined,
            billId: updatedOrder.id,
          });
        }
      }
      // Kitchen fallback: if this UPDATE is the first time kitchen is seeing
      // this order (INSERT was silently dropped by Supabase for non-owner users),
      // show a "new order" notification so kitchen knows to start preparing.
      if (
        (isStationRole(role) || role === "waiter") &&
        !existingOrder &&
        updatedOrder.payment_status !== "completed"
      ) {
        pushNotification({
          id: `insert:${updatedOrder.id}:${Date.now()}`,
          message: `New order at Table ${tableNum}`,
          variant: "info" as const,
          tableId: updatedOrder.table_id ?? undefined,
          billId: updatedOrder.id,
        });
      }

      // Detect: any individual item that just became ready
      if (existingOrder && (role === "waiter" || isManagerRole(role))) {
        const oldByLineId = new Map(
          existingOrder.items
            .filter((i) => !!i.line_id)
            .map((i) => [i.line_id as string, i]),
        );

        const newlyReady = updatedOrder.items.filter((updatedItem) => {
          const old =
            (updatedItem.line_id
              ? oldByLineId.get(updatedItem.line_id)
              : undefined) ??
            existingOrder.items.find(
              (o) =>
                o.menu_item_id === updatedItem.menu_item_id &&
                o.size_id === updatedItem.size_id,
            );
          return updatedItem.status === "ready" && old?.status !== "ready";
        });

        if (newlyReady.length > 0) {
          const itemNames = newlyReady
            .map((i) =>
              i.size_name !== "Regular"
                ? `${i.item_name} (${i.size_name})`
                : i.item_name,
            )
            .join(", ");

          pushNotification({
            id: `ready:${updatedOrder.id}:${Date.now()}`,
            message: `Table ${tableNum}: ${itemNames} ${
              newlyReady.length === 1 ? "is" : "are"
            } ready for pickup`,
            variant: "success" as const,
            sound: "item-ready" as const,
            tableId: updatedOrder.table_id ?? undefined,
            billId: updatedOrder.id,
          });
        }
      }

      // Detect: payment just completed
      const justPaid =
        existingOrder?.payment_status !== "completed" &&
        updatedOrder.payment_status === "completed";

      if (justPaid && (isStationRole(role) || role === "waiter")) {
        pushNotification({
          id: `paid:${updatedOrder.id}:${Date.now()}`,
          message: `Table ${tableNum}: payment received`,
          variant: "success" as const,
          sound: "payment" as const,
          tableId: updatedOrder.table_id ?? undefined,
          billId: updatedOrder.id,
        });
      }

      // A paid or written-off bill leaves the screen, a moved bill goes to its new table, any other change updates the
      // bill in place. Other bills at the same table are left as they are.
      heardAt.current.set(updatedOrder.id, Date.now());
      setTables((prev) => sortTables(applyOrderChange(prev, updatedOrder)));
    },
    [role, pushNotification, takeawayChanged],
  );

  useOrderRealtime({
    businessId,
    onInsert: handleOrderInsert,
    onUpdate: handleOrderUpdate,
    onResync: fetchData,
  });

  // ── Manual data fetching ──────────────────────────────────────────────────

  const handleOrderSubmitting = useCallback((tableId: string) => {
    suppressInsertRef.current = { tableId, expiresAt: Date.now() + 8000 };
  }, []);

  // The order was not created, so no INSERT of ours is coming: stop ignoring the next real one.
  const handleOrderFailed = useCallback(() => {
    suppressInsertRef.current = null;
  }, []);

  const handleOrderPlaced = useCallback(() => {
    setActivePanel(null);
    // Realtime INSERT handles the immediate UI update.
    // Silent background refetch keeps totals/tax rates in sync.
    fetchData();
  }, [fetchData]);

  // For EDITS we must NOT call fetchData() here. If we do, fetchData() can
  // complete and update tablesRef *before* the Supabase realtime UPDATE event
  // fires — making existingOrder === updatedOrder in handleOrderUpdate so
  // addedItems / cancelledItems both come out empty and no notification fires.
  // The realtime UPDATE event carries the full updated order and updates state
  // itself, so no manual refetch is needed.
  const handleOrderEdited = useCallback((tableId: string, orderId: string) => {
    // Suppress only the immediate self-echo update for this exact order.
    // TTL prevents stale suppression from impacting later legitimate events.
    suppressEditRef.current = {
      tableId,
      orderId,
      expiresAt: Date.now() + 8000,
    };
    setActivePanel(null);
  }, []);

  const handleTablePaid = useCallback(() => {
    // Realtime UPDATE already removed the paid order from state.
    // Silent background refetch ensures nothing was missed.
    fetchData();
  }, [fetchData]);

  const handleTableSwitched = useCallback((orderId: string) => {
    // Local actor gets react-hot-toast from the dialog itself. Suppress the
    // immediate realtime echo table-notification on this same device only.
    suppressSwitchRef.current = {
      orderId,
      expiresAt: Date.now() + 8000,
    };
    // Realtime update should move the order between tables immediately.
    // Fetch once to reconcile in case this client missed a channel event.
    fetchData();
  }, [fetchData]);

  if (isLoading) return <OrdersSkeleton requests={canAnswerRequests} />;
  if (refresh.fatal) return <OrderError message={refresh.fatal} onRetry={fetchData} />;

  // "Jump to table": an occupied table opens (its pop-up on a wide screen, its card in the list on a phone), an empty one
  // starts a new order (not for the kitchen or bar): there is nothing else to do with an empty table, and Back leaves.
  const jumpToTable = (table: TableWithOrder) => {
    // Show every table, so the one that opens is not filtered out from under its pop-up.
    setFilter("all");
    if (table.active_order) {
      if (window.matchMedia("(max-width: 767.98px)").matches) setPhoneReveal({ id: table.id, at: Date.now() });
      else setOpenTableId(table.id);
    } else if (!isStationRole(role)) setActivePanel({ mode: "add", tableId: table.id, tableNumber: table.table_number });
  };

  // What needs an answer is always in the side column. This is the rest of guest ordering: the pause switch, the
  // tables that are ordering and the blocked phones.
  const guestOrderingButton = (
    <Button
      type="button"
      variant="outline"
      onClick={() => setView(view === "tables" ? "requests" : "tables")}
      aria-pressed={view === "requests"}
      className="aria-pressed:border-transparent aria-pressed:bg-primary-strong aria-pressed:text-white aria-pressed:hover:bg-copper-800 aria-pressed:hover:text-white"
    >
      {view === "requests" ? "Back to tables" : "Guest ordering"}
    </Button>
  );

  return (
    <PageShell>
      <ConnectionBanner />
      {refresh.warning && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>{refresh.warning}</span>
          <button type="button" onClick={fetchData} className="min-h-11 shrink-0 font-semibold underline underline-offset-2 md:min-h-9 coarse:min-h-11">
            Try again
          </button>
        </div>
      )}
      {/* Tables calling a waiter: above the tabs, so the owner and waiters see them whichever tab is open. */}
      {/* With the Requests column on screen the calls are in it; otherwise (a waiter, guest ordering off, the Guest ordering view) they are here. */}
      {!activePanel && !(canAnswerRequests && requests.visible && view === "tables") && <CallsStrip />}
      {/* While an order is open its panel has the page's heading (the table, or New takeaway), so there is one. */}
      {!activePanel && (
      <PageHeader
        title="Orders"
        description={`${tables.filter((t) => t.active_order).length} of ${
                tables.length
              } table${tables.length !== 1 ? "s" : ""} occupied${
                canTakeaway ? ` · ${takeaways.takeaways.length} takeaway` : ""
              }`}
        actions={
          // The Guest ordering button counts too: in that view it is the way back to the tables.
          !activePanel && (canTakeaway || (canAnswerRequests && requests.reachable) || (view === "tables" && tables.length > 0)) ? (
            <>
              {/* Find table sits first in the header's actions: on a phone it is a full-width field above the buttons. */}
              {view === "tables" && tables.length > 0 && <TableJump tables={tables} onJump={jumpToTable} />}
              {canAnswerRequests && requests.reachable && guestOrderingButton}
              {canTakeaway && view === "tables" && (
                // Not until the list has been read once: the new takeaway's bill needs the restaurant's rates from that read.
                <Button type="button" disabled={!takeaways.loaded} onClick={() => setActivePanel({ mode: "takeaway" })}>
                  <ShoppingBag className="mr-1.5 size-4" aria-hidden="true" />
                  New takeaway
                </Button>
              )}
            </>
          ) : undefined
        }
      />
      )}

      {/* From 1280px a request that needs an answer stays in a column beside the tables, where it cannot be missed.
          Below that it stacks above them, and with nothing to answer it is not shown at all. It stays in the column while
          guest ordering is on, so the page does not shift when a request arrives. */}
      <div
        className={
          !activePanel && view === "tables" && showAside
            ? cn("grid gap-4", !wide && "xl:grid-cols-[minmax(0,1fr)_20rem] 2xl:grid-cols-[minmax(0,1fr)_22rem]")
            : undefined
        }
      >
        <aside
          className={
            !activePanel && view === "tables" && showAside
              ? cn("space-y-4", !wide && "xl:order-2")
              : undefined
          }
        >
          {canAnswerRequests && (
            <TableRequests
              businessId={businessId}
              active={!activePanel}
              column={view === "tables"}
              wide={wide}
              focus={requestsFocus}
              onState={setRequests}
            />
          )}
        </aside>

        {/* Content */}
        <div
          className={`min-w-0 xl:order-1 ${
            canAnswerRequests && !activePanel && view !== "tables" ? "hidden" : ""
          }`}
        >
          {activePanel?.mode === "takeaway" && canTakeaway ? (
            <NewTakeawayPanel
              key={activePanel.existing?.id ?? "new"}
              existing={activePanel.existing}
              canEditMenu={canEditMenu}
              rates={takeaways.rates}
              actions={takeaways}
              onBack={() => setActivePanel(null)}
              onPlaced={() => {
                void takeaways.refresh();
                setFilter("takeaway");
                setActivePanel(null);
              }}
            />
          ) : activePanel?.mode === "add" && !isStationRole(role) ? (
            <AddOrderPanel
              tableId={activePanel.tableId}
              tableNumber={activePanel.tableNumber}
              existingOrder={activePanel.existingOrder}
              newBill={activePanel.newBill}
              canEditMenu={canEditMenu}
              canSetStatus={canSetStatus}
              canToGo={takeawayEnabled}
              onBack={() => setActivePanel(null)}
              onOrderPlaced={handleOrderPlaced}
              onOrderSubmitting={handleOrderSubmitting}
              onOrderFailed={handleOrderFailed}
              onOrderUpdated={(tableId, orderId) =>
                handleOrderEdited(tableId, orderId)
              }
            />
          ) : (
            <>
              {tables.length > 0 && (
                <div className="mb-6">
                  <TableFilters
                    tables={tables}
                    takeawayCount={canTakeaway ? takeaways.takeaways.length : undefined}
                    unseen={unseenTabs}
                    value={filter}
                    onChange={setFilter}
                  />
                </div>
              )}
              {/* A tab's content slides in (keyed by the tab, so it plays on each change); a still screen for anyone who
                  asks for less motion. */}
              <div
                key={filter}
                className={cn(
                  slideFrom && "duration-300 ease-out animate-in fade-in motion-reduce:animate-none",
                  slideFrom === "right" && "slide-in-from-right-8",
                  slideFrom === "left" && "slide-in-from-left-8",
                )}
              >
              {/* The Takeaway tab: all of them. On the All tab they come after Ready to serve (see below). */}
              {canTakeaway && filter === "takeaway" && (
                <TakeawaySection actions={takeaways} canAdd onNew={() => setActivePanel({ mode: "takeaway" })}
                      onChange={(t) => setActivePanel({ mode: "takeaway", existing: t })} />
              )}
              {/* With nothing ordered, the note sits here, under the tabs and beside the Requests column, not above the page. */}
              {tables.length > 0 && filter === "all" && !tables.some((t) => t.active_order) && (
                <p className="mb-4 text-sm text-muted-foreground">
                  No orders yet. Orders appear here as tables order.
                </p>
              )}
              {tables.length > 0 && filter !== "takeaway" && shownTables.length === 0 && (
                <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
                  No tables match this filter.
                </p>
              )}
              {(tables.length === 0 || shownTables.length > 0) && (
              <>
              {/* Mobile: accordion list */}
              <div className="md:hidden max-w-2xl">
                {/* The phone gets the same Ready to serve list as a wide screen: a waiter carries dishes with a phone in
                    hand. A row opens its table in the list below. */}
                {showServeList && (filter === "all" || filter === "serve") && (
                  <div className="mb-6">
                    <ReadyToServe
                      tables={tables}
                      onOpenTable={(id) => setPhoneReveal({ id, at: Date.now() })}
                      showAll={filter === "serve"}
                      showEmpty={filter === "all"}
                    />
                  </div>
                )}
                <TableAccordionList
                  tables={shownTables}
                  allTables={tables}
                  role={role}
                  reveal={phoneReveal}
                  onAddOrder={(tableId, tableNumber, newBill) =>
                    setActivePanel({ mode: "add", tableId, tableNumber, ...(newBill ? { newBill: true } : {}) })
                  }
                  onEditOrder={(tableId, tableNumber, order) =>
                    setActivePanel({
                      mode: "add",
                      tableId,
                      tableNumber,
                      existingOrder: order,
                    })
                  }
                  onTablePaid={handleTablePaid}
                  onTableSwitched={handleTableSwitched}
                  takeawayEnabled={takeawayEnabled}
                />
                {/* On a phone the takeaways come after the tables, so the tables that need serving are on the first
                    screen; a couple show, with a way to the rest (the Takeaway tab shows them all). */}
                {canTakeaway && filter === "all" && takeaways.takeaways.length > 0 && (
                  <div className="mt-8">
                    <TakeawaySection
                      actions={takeaways}
                      canAdd
                      onNew={() => setActivePanel({ mode: "takeaway" })}
                      onChange={(t) => setActivePanel({ mode: "takeaway", existing: t })}
                      limit={2}
                      onSeeAll={() => setFilter("takeaway")}
                    />
                  </div>
                )}
              </div>

              {/* Desktop: a grid of cards; a card opens its table in a panel */}
              <div className="hidden md:block">
                {showServeList && (filter === "all" || filter === "serve") && (
                  <div className="mb-10">
                    <ReadyToServe
                      tables={tables}
                      onOpenTable={setOpenTableId}
                      showAll={filter === "serve"}
                      showEmpty={filter === "all"}
                    />
                  </div>
                )}
                {/* After Ready to serve, which is what needs doing first; the rest of the tables follow. */}
                {canTakeaway && filter === "all" && (
                  <TakeawaySection
                    actions={takeaways}
                    canAdd
                    onNew={() => setActivePanel({ mode: "takeaway" })}
                      onChange={(t) => setActivePanel({ mode: "takeaway", existing: t })}
                    limit={4}
                    onSeeAll={() => setFilter("takeaway")}
                  />
                )}
                <TableGridView
                  tables={shownTables}
                  allTables={tables}
                  role={role}
                  openTableId={openTableId}
                  openerRef={openerRef}
                  // Every tab is laid out the same way, a heading and then its tables. A tab's filter is exactly one of
                  // the groups (TableFilters), so on a single tab it is one heading whose count matches the tab's.
                  grouped
                  serveList={showServeList}
                  only={filter === "all" || filter === "takeaway" ? undefined : filter}
                  hasAside={!activePanel && view === "tables" && showAside && !wide}
                  onOpenTableChange={setOpenTableId}
                  onAddOrder={(tableId, tableNumber, newBill) =>
                    setActivePanel({ mode: "add", tableId, tableNumber, ...(newBill ? { newBill: true } : {}) })
                  }
                  onEditOrder={(tableId, tableNumber, order) =>
                    setActivePanel({
                      mode: "add",
                      tableId,
                      tableNumber,
                      existingOrder: order,
                    })
                  }
                  onTablePaid={handleTablePaid}
                  onTableSwitched={handleTableSwitched}
                  takeawayEnabled={takeawayEnabled}
                />
              </div>
              </>
              )}
              </div>
            </>
          )}
        </div>
        {/* Inside the grid (it takes no cell: it is positioned out of the flow), not a page section of its own, so the
            page's section spacing adds no empty band under the tables. */}
        <p className="sr-only" aria-live="polite" aria-atomic="true">
          {announcement}
        </p>
      </div>
    </PageShell>
  );
}

