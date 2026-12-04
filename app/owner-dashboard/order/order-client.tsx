"use client";

import { useAuthProfile, useCan } from "@/components/AuthProvider";
import AddOrderPanel from "@/components/order/AddOrderPanel";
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
import { Order, OrderRole, TableWithOrder, isManagerRole, isStationRole } from "@/lib/types/order";
import {
  playItemReadySound,
  playNewOrderSound,
  playPaymentSound,
} from "@/lib/utils/notification-sound";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { applyOrderChange, billName, billsOf, findBill, sortTables } from "@/lib/utils/table-bills";

type ActivePanel = {
  mode: "add";
  tableId: string;
  tableNumber: string;
  existingOrder?: Order;
  /** A new group's order on a bill of its own, at a table that has a bill. */
  newBill?: boolean;
} | null;

export type OrderPageInitialData = {
  tables: TableWithOrder[];
};

export default function OrderClient({
  initialData,
}: {
  /** Loaded on the server; null makes the page fetch it itself. */
  initialData: OrderPageInitialData | null;
}) {
  const { profile } = useAuthProfile();
  // Derive a safe role — kitchen/waiter/owner. Defaults to owner if profile not
  // yet loaded (brief flash is fine; buttons are protected by role check anyway).
  const role: OrderRole =
    (profile?.role as OrderRole | undefined) ?? "restaurant-owner";
  // What this person may do on the page beyond their role's usual work: the owner and a restaurant admin hold both, a
  // waiter only what the owner has granted. The server checks every action again.
  const canAnswerRequests = useCan("session:manage");
  const canEditMenu = useCan("menu:edit");

  // For waiter/kitchen the profile already carries employer_business_id, so we
  // can start the realtime subscription before the first table fetch resolves.
  // For owners, fall back to tables[0].business_id once tables are loaded.
  const profileBusinessId = profile?.employer_business_id ?? null;
  const [tables, setTables] = useState<TableWithOrder[]>(
    initialData?.tables ?? [],
  );
  const [isLoading, setIsLoading] = useState(initialData === null);
  // A failed refresh replaces the page only before any data has loaded; after that it is a warning beside the data.
  const [refresh, setRefresh] = useState<RefreshState>({ loaded: initialData !== null, fatal: null, warning: null });
  const [activePanel, setActivePanel] = useState<ActivePanel>(null);
  // The owner's extra views (plan 9.2): both stations side by side, and the ready lines across
  // tables. Only the owner sees the switch; kitchen and bar get their own screen from page.tsx.
  const [view, setView] = useState<"tables" | "requests">("tables");
  useWakeLock(); // the owner's and waiter's screen stays on while it is open (plan 9.5 rule 6)
  // What customers are asking (plan 14.5). The view stays mounted while another tab is open, so the
  // badge and the sound keep working; the tab itself shows only when customer ordering is in use.
  const [requests, setRequests] = useState<RequestsState>({ count: 0, visible: false });
  // Customer ordering switched off while the Requests tab is open: there is no tab left, so go back to the tables.
  useEffect(() => {
    if (!requests.visible && view === "requests") setView("tables");
  }, [requests.visible, view]);
  // The bell, a toast or a push notification opened a request: show the Requests tab once it is there. From another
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
  if (wantRequests && requests.visible) {
    setWantRequests(false);
    setView("requests");
  }
  // Per-table unread count — incremented on new events, cleared when the user opens the table
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  // Per-table notification history — populated alongside the top banner so
  // missed notifications are still readable when the user opens the table later.
  const [tableNotifications, setTableNotifications] = useState<
    Record<string, OrderNotification[]>
  >({});
  const MAX_TABLE_NOTIFICATIONS = 30;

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

  // Writes to the per-table notification history and plays the sound immediately.
  const pushNotification = useCallback((notif: OrderNotification) => {
    // The history belongs to the bill (the card), not the table: two groups' bills at one table each keep their own.
    const key = notif.billId ?? notif.tableId;
    if (key) {
      setTableNotifications((prev) => ({
        ...prev,
        [key]: [...(prev[key] ?? []), notif].slice(-MAX_TABLE_NOTIFICATIONS),
      }));
    }
    if (notif.sound === "new-order") playNewOrderSound();
    else if (notif.sound === "item-ready") playItemReadySound();
    else if (notif.sound === "payment") playPaymentSound();
  }, [MAX_TABLE_NOTIFICATIONS]);

  // businessId: prefer profile value (available immediately) over tables[0]
  const tablesBusinessId = useMemo(
    () => (tables.length > 0 ? tables[0].business_id : null),
    [tables],
  );
  const businessId = profileBusinessId ?? tablesBusinessId;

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
      setTables(result.tables || []);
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
          tableId: newOrder.table_id,
          billId: newOrder.id,
        });
        setUnreadCounts((prev) => ({
          ...prev,
          [newOrder.id]: (prev[newOrder.id] ?? 0) + 1,
        }));
      }

      setTables((prev) => sortTables(applyOrderChange(prev, newOrder)));
    },
    [pushNotification],
  );

  const handleOrderUpdate = useCallback(
    (updatedOrder: Order) => {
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
          tableId: updatedOrder.table_id,
          billId: updatedOrder.id,
        });
        setUnreadCounts((prev) => ({
          ...prev,
          [updatedOrder.id]: (prev[updatedOrder.id] ?? 0) + 1,
        }));
      }

      if (
        !isSuppressed &&
        !isTableSwitch &&
        existingOrder &&
        updatedOrder.payment_status === "pending"
      ) {
        const bumpUnread = () =>
          setUnreadCounts((prev) => ({
            ...prev,
            [updatedOrder.id]: (prev[updatedOrder.id] ?? 0) + 1,
          }));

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
            tableId: updatedOrder.table_id,
            billId: updatedOrder.id,
          });
          bumpUnread();
        }

        if (reorderedItems.length > 0) {
          const itemNames = reorderedItems
            .map((i) => `${i.itemName} (+${i.delta})`)
            .join(", ");

          pushNotification({
            id: `reorder:${updatedOrder.id}:${Date.now()}`,
            message: `Table ${tableNum}: reordered ${itemNames}`,
            variant: "info" as const,
            tableId: updatedOrder.table_id,
            billId: updatedOrder.id,
          });
          bumpUnread();
        }

        if (quantityChanges.length > 0) {
          const changeText = quantityChanges
            .map((c) => `${c.itemName} +${c.delta}`)
            .join(", ");

          pushNotification({
            id: `qty:${updatedOrder.id}:${Date.now()}`,
            message: `Table ${tableNum}: quantity updated (${changeText})`,
            variant: "info" as const,
            tableId: updatedOrder.table_id,
            billId: updatedOrder.id,
          });
          bumpUnread();
        }

        if (cancelledItems.length > 0) {
          const itemNames = cancelledItems
            .map((i) => `${i.itemName} (-${i.delta})`)
            .join(", ");

          pushNotification({
            id: `cancelled:${updatedOrder.id}:${Date.now()}`,
            message: `Table ${tableNum}: ${itemNames} cancelled`,
            variant: "warning" as const,
            tableId: updatedOrder.table_id,
            billId: updatedOrder.id,
          });
          bumpUnread();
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
          tableId: updatedOrder.table_id,
          billId: updatedOrder.id,
        });
        setUnreadCounts((prev) => ({
          ...prev,
          [updatedOrder.id]: (prev[updatedOrder.id] ?? 0) + 1,
        }));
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
            tableId: updatedOrder.table_id,
            billId: updatedOrder.id,
          });
          setUnreadCounts((prev) => ({
            ...prev,
            [updatedOrder.id]: (prev[updatedOrder.id] ?? 0) + 1,
          }));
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
          tableId: updatedOrder.table_id,
          billId: updatedOrder.id,
        });
      }

      // A paid or written-off bill leaves the screen, a moved bill goes to its new table, any other change updates the
      // bill in place. Other bills at the same table are left as they are.
      setTables((prev) => sortTables(applyOrderChange(prev, updatedOrder)));

      // A bill that is closed (paid, written off, cancelled) cannot be opened any more, so its unread count and notes
      // could never be cleared: drop them with it. A bill that only moved keeps them.
      if (updatedOrder.payment_status !== "pending") {
        const drop = <T,>(prev: Record<string, T>) => {
          if (!(updatedOrder.id in prev)) return prev;
          const next = { ...prev };
          delete next[updatedOrder.id];
          return next;
        };
        setUnreadCounts(drop);
        setTableNotifications(drop);
      }
    },
    [role, pushNotification],
  );

  useOrderRealtime({
    businessId,
    onInsert: handleOrderInsert,
    onUpdate: handleOrderUpdate,
    onResync: fetchData,
  });

  // `key` is the card's: a bill's id
  const handleTableOpen = useCallback((key: string) => {
    setUnreadCounts((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const dismissTableNotification = useCallback(
    (tableId: string, notifId: string) => {
      setTableNotifications((prev) => {
        const list = (prev[tableId] ?? []).filter((n) => n.id !== notifId);
        if (list.length === 0) {
          const { [tableId]: _removed, ...rest } = prev;
          void _removed; // Intentionally unused
          return rest;
        }
        return { ...prev, [tableId]: list };
      });
    },
    [],
  );

  const clearTableNotifications = useCallback((tableId: string) => {
    setTableNotifications((prev) => {
      const { [tableId]: _removed, ...rest } = prev;
      void _removed; // Intentionally unused
      return rest;
    });
  }, []);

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

  if (isLoading) return <OrdersSkeleton />;
  if (refresh.fatal) return <OrderError message={refresh.fatal} onRetry={fetchData} />;

  return (
    <PageShell>
      <ConnectionBanner />
      {refresh.warning && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>{refresh.warning}</span>
          <button type="button" onClick={fetchData} className="min-h-11 shrink-0 font-semibold underline underline-offset-2 md:min-h-9">
            Try again
          </button>
        </div>
      )}
      {/* Tables calling a waiter: above the tabs, so the owner and waiters see them whichever tab is open. */}
      {!activePanel && <CallsStrip />}
      <PageHeader
        title="Orders"
        description={
          activePanel
            ? "Adding order"
            : `${tables.filter((t) => t.active_order).length} of ${
                tables.length
              } table${tables.length !== 1 ? "s" : ""} occupied`
        }
        actions={
          canAnswerRequests && !activePanel && requests.visible ? (
          <div className="flex max-w-full overflow-x-auto rounded-lg border p-0.5 text-sm">
            {(
              [
                ["tables", "Tables"],
                ...(requests.visible ? ([["requests", "Requests"]] as const) : []),
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setView(key)}
                aria-pressed={view === key}
                className={`min-h-11 shrink-0 rounded-md px-3 py-1.5 md:min-h-9 ${
                  view === key ? "bg-primary-strong text-white" : "text-muted-foreground"
                }`}
              >
                {label}
                {key === "requests" && requests.count > 0 && (
                  <span
                    aria-label={`${requests.count} waiting`}
                    className="ml-1.5 rounded-full bg-red-600 px-1.5 py-0.5 text-xs font-semibold text-white"
                  >
                    {requests.count}
                  </span>
                )}
              </button>
            ))}
          </div>
          ) : undefined
        }
      />

      {canAnswerRequests && (
        <TableRequests
          businessId={businessId}
          active={!activePanel && view === "requests"}
          onState={setRequests}
        />
      )}

      {!activePanel && tables.length > 0 && !tables.some((t) => t.active_order) && (
        <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          No orders yet. Orders appear here as tables order.
        </p>
      )}

      {/* Content */}
      <div
        className={`${activePanel ? "max-w-5xl" : ""} ${
          canAnswerRequests && !activePanel && view !== "tables" ? "hidden" : ""
        }`}
      >
        {activePanel && !isStationRole(role) ? (
          <AddOrderPanel
            tableId={activePanel.tableId}
            tableNumber={activePanel.tableNumber}
            existingOrder={activePanel.existingOrder}
            newBill={activePanel.newBill}
            canEditMenu={canEditMenu}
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
            {/* Mobile: accordion list */}
            <div className="md:hidden max-w-2xl">
              <TableAccordionList
                tables={tables}
                role={role}
                unreadCounts={unreadCounts}
                tableNotifications={tableNotifications}
                onTableOpen={handleTableOpen}
                onDismissTableNotification={dismissTableNotification}
                onClearTableNotifications={clearTableNotifications}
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
              />
            </div>

            {/* Desktop: kanban grid */}
            <div className="hidden md:block">
              <TableGridView
                tables={tables}
                role={role}
                unreadCounts={unreadCounts}
                tableNotifications={tableNotifications}
                onTableOpen={handleTableOpen}
                onDismissTableNotification={dismissTableNotification}
                onClearTableNotifications={clearTableNotifications}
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
              />
            </div>
          </>
        )}
      </div>
    </PageShell>
  );
}

