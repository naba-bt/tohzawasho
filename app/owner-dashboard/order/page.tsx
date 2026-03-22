"use client";

import { useAuth } from "@/components/AuthProvider";
import AddOrderPanel from "@/components/order/AddOrderPanel";
import type { OrderNotification } from "@/components/order/OrderNotificationBanner";
import TableAccordionList from "@/components/order/TableAccordionList";
import TableGridView from "@/components/order/TableGridView";
import { OrderError } from "@/components/ui/dashboard-error";
import { OrderLoading } from "@/components/ui/dashboard-loading";
import { getTablesWithOrderStatus } from "@/lib/actions/order/actions";
import { getTaxSettings } from "@/lib/actions/settings/actions";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import { Order, OrderRole, TableWithOrder } from "@/lib/types/order";
import {
  playItemReadySound,
  playNewOrderSound,
  playPaymentSound,
  primeAudioContext,
} from "@/lib/utils/notification-sound";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// Mirrors the sort applied by getTablesWithOrderStatus on the server so that
// realtime updates keep the list in the correct order without a full refetch.
// Occupied tables first (oldest order at top), then empty tables by number.
function sortTables(tables: TableWithOrder[]): TableWithOrder[] {
  return [...tables].sort((a, b) => {
    const aOrder = a.active_order;
    const bOrder = b.active_order;
    if (aOrder && bOrder) {
      return (
        new Date(aOrder.created_at).getTime() -
        new Date(bOrder.created_at).getTime()
      );
    }
    if (aOrder) return -1;
    if (bOrder) return 1;
    return (
      Number(a.table_number) - Number(b.table_number) ||
      String(a.table_number).localeCompare(String(b.table_number))
    );
  });
}

type ActivePanel = {
  mode: "add";
  tableId: string;
  tableNumber: string;
  existingOrder?: Order;
} | null;

export default function OrderPage() {
  const { profile } = useAuth();
  // Derive a safe role — kitchen/waiter/owner. Defaults to owner if profile not
  // yet loaded (brief flash is fine; buttons are protected by role check anyway).
  const role: OrderRole =
    (profile?.role as OrderRole | undefined) ?? "restaurant-owner";

  // For waiter/kitchen the profile already carries employer_business_id, so we
  // can start the realtime subscription before the first table fetch resolves.
  // For owners, fall back to tables[0].business_id once tables are loaded.
  const profileBusinessId = profile?.employer_business_id ?? null;
  const [tables, setTables] = useState<TableWithOrder[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activePanel, setActivePanel] = useState<ActivePanel>(null);
  const [defaultGstRate, setDefaultGstRate] = useState(0);
  const [defaultServiceChargeRate, setDefaultServiceChargeRate] = useState(0);
  // Per-table unread count — incremented on new events, cleared when the user opens the table
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  // Per-table notification history — populated alongside the top banner so
  // missed notifications are still readable when the user opens the table later.
  const [tableNotifications, setTableNotifications] = useState<
    Record<string, OrderNotification[]>
  >({});

  // Ref to suppress self-notifications: when THIS device edits an order, the
  // realtime UPDATE fires back to us too. We skip add/cancel detection for that
  // one event so the editor doesn't get a badge for their own action.
  const suppressEditRef = useRef<{
    tableId: string;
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
    if (notif.tableId) {
      setTableNotifications((prev) => ({
        ...prev,
        [notif.tableId!]: [...(prev[notif.tableId!] ?? []), notif],
      }));
    }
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

  const fetchData = useCallback(async () => {
    try {
      setError(null);
      const [tablesResult, taxResult] = await Promise.all([
        getTablesWithOrderStatus(),
        getTaxSettings(),
      ]);

      if (tablesResult.success && tablesResult.tables) {
        setTables(tablesResult.tables);
      } else {
        setError(tablesResult.error ?? "Failed to fetch tables");
      }

      if (taxResult.success && taxResult.data) {
        setDefaultGstRate(taxResult.data.gst_rate);
        setDefaultServiceChargeRate(taxResult.data.service_charge_rate);
      }
    } catch {
      setError("Failed to load data");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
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

  // Prime the AudioContext on the first user interaction so that sounds work
  // on mobile Chrome/Android (AudioContext starts suspended without this).
  useEffect(() => {
    const handler = () => {
      primeAudioContext();
      document.removeEventListener("pointerdown", handler);
    };
    document.addEventListener("pointerdown", handler, { once: true });
    return () => document.removeEventListener("pointerdown", handler);
  }, []);

  // ── Realtime callbacks ────────────────────────────────────────────────────

  const handleOrderInsert = useCallback(
    (newOrder: Order) => {
      const table = tablesRef.current.find((t) => t.id === newOrder.table_id);
      const tableNum = table?.table_number ?? "?";

      // All roles get notified about new orders.
      // Clear stale notifications from any previous order at this table first.
      setTableNotifications((prev) => {
        const { [newOrder.table_id]: _removed, ...rest } = prev;
        void _removed; // Intentionally unused
        return rest;
      });
      pushNotification({
        id: `insert:${newOrder.id}:${Date.now()}`,
        message: `New order at Table ${tableNum}`,
        variant: "info" as const,
        sound: "new-order" as const,
        tableId: newOrder.table_id,
      });
      setUnreadCounts((prev) => ({
        ...prev,
        [newOrder.table_id]: (prev[newOrder.table_id] ?? 0) + 1,
      }));

      setTables((prev) =>
        sortTables(
          prev.map((t) =>
            t.id === newOrder.table_id ? { ...t, active_order: newOrder } : t,
          ),
        ),
      );
    },
    [pushNotification],
  );

  const handleOrderUpdate = useCallback(
    (updatedOrder: Order) => {
      // Read current state from ref (pure — no side effects inside setter)
      const table = tablesRef.current.find(
        (t) => t.id === updatedOrder.table_id,
      );
      const tableNum = table?.table_number ?? "?";
      const existingOrder = table?.active_order;

      // If this UPDATE was triggered by THIS device's edit, skip add/cancel
      // detection for it — the editor already knows what they changed.
      const suppression = suppressEditRef.current;
      const isSuppressed =
        !!suppression &&
        suppression.tableId === updatedOrder.table_id &&
        suppression.orderId === updatedOrder.id &&
        Date.now() < suppression.expiresAt;
      if (isSuppressed) suppressEditRef.current = null;

      // Detect: new items were added to an existing order via the Edit button.
      // This is the primary realtime signal for kitchen when owner/waiter
      // adds more items to a table that is already being served.
      if (
        !isSuppressed &&
        existingOrder &&
        updatedOrder.payment_status !== "completed"
      ) {
        const addedItems = updatedOrder.items.filter(
          (updatedItem) =>
            updatedItem.status === "pending" &&
            !existingOrder.items.some(
              (o) =>
                o.menu_item_id === updatedItem.menu_item_id &&
                o.size_id === updatedItem.size_id,
            ),
        );

        if (addedItems.length > 0) {
          const itemNames = addedItems
            .map((i) =>
              i.size_name !== "Regular"
                ? `${i.item_name} (${i.size_name})`
                : i.item_name,
            )
            .join(", ");

          pushNotification({
            id: `added:${updatedOrder.id}:${Date.now()}`,
            message: `Table ${tableNum}: ${itemNames} added to order`,
            variant: "info" as const,
            sound: "new-order" as const,
            tableId: updatedOrder.table_id,
          });
          setUnreadCounts((prev) => ({
            ...prev,
            [updatedOrder.table_id]: (prev[updatedOrder.table_id] ?? 0) + 1,
          }));
        }
      }

      // Detect: reordered items where a previously progressed line was increased.
      // Example: item was served, owner/waiter edits order and increases quantity.
      // Backend resets this merged line to pending, so notify kitchen/owner/waiter.
      if (
        !isSuppressed &&
        existingOrder &&
        updatedOrder.payment_status !== "completed"
      ) {
        const reorderedItems = updatedOrder.items
          .map((updatedItem) => {
            const old = existingOrder.items.find(
              (o) =>
                o.menu_item_id === updatedItem.menu_item_id &&
                o.size_id === updatedItem.size_id,
            );

            if (!old) return null;
            if (updatedItem.quantity <= old.quantity) return null;
            if (old.status === "pending") return null;
            if (updatedItem.status !== "pending") return null;

            return {
              itemName:
                updatedItem.size_name !== "Regular"
                  ? `${updatedItem.item_name} (${updatedItem.size_name})`
                  : updatedItem.item_name,
              delta: updatedItem.quantity - old.quantity,
            };
          })
          .filter((c): c is { itemName: string; delta: number } => c !== null);

        if (reorderedItems.length > 0) {
          const itemNames = reorderedItems
            .map((i) => `${i.itemName} (+${i.delta})`)
            .join(", ");

          pushNotification({
            id: `reorder:${updatedOrder.id}:${Date.now()}`,
            message: `Table ${tableNum}: reordered ${itemNames}`,
            variant: "info" as const,
            sound: "new-order" as const,
            tableId: updatedOrder.table_id,
          });
          setUnreadCounts((prev) => ({
            ...prev,
            [updatedOrder.table_id]: (prev[updatedOrder.table_id] ?? 0) + 1,
          }));
        }
      }

      // Detect: quantity changes on existing pending items (same item/size, different qty)
      if (
        !isSuppressed &&
        existingOrder &&
        updatedOrder.payment_status !== "completed"
      ) {
        const quantityChanges = updatedOrder.items
          .map((updatedItem) => {
            const old = existingOrder.items.find(
              (o) =>
                o.menu_item_id === updatedItem.menu_item_id &&
                o.size_id === updatedItem.size_id,
            );

            if (!old) return null;
            if (old.quantity === updatedItem.quantity) return null;

            // Keep notifications focused on editable/pending lines.
            if (old.status !== "pending" || updatedItem.status !== "pending") {
              return null;
            }

            return {
              itemName:
                updatedItem.size_name !== "Regular"
                  ? `${updatedItem.item_name} (${updatedItem.size_name})`
                  : updatedItem.item_name,
              delta: updatedItem.quantity - old.quantity,
            };
          })
          .filter((c): c is { itemName: string; delta: number } => c !== null);

        if (quantityChanges.length > 0) {
          const changeText = quantityChanges
            .map(
              (c) => `${c.itemName} ${c.delta > 0 ? `+${c.delta}` : c.delta}`,
            )
            .join(", ");

          pushNotification({
            id: `qty:${updatedOrder.id}:${Date.now()}`,
            message: `Table ${tableNum}: quantity updated (${changeText})`,
            variant: "info" as const,
            tableId: updatedOrder.table_id,
          });
          setUnreadCounts((prev) => ({
            ...prev,
            [updatedOrder.table_id]: (prev[updatedOrder.table_id] ?? 0) + 1,
          }));
        }
      }

      // Detect: pending items removed from an existing order via the Edit button.
      // Only "pending" items can be meaningfully cancelled — anything already
      // preparing/ready/served should be handled in person by the kitchen/waiter.
      if (
        !isSuppressed &&
        existingOrder &&
        updatedOrder.payment_status !== "completed"
      ) {
        const cancelledItems = existingOrder.items.filter(
          (oldItem) =>
            oldItem.status === "pending" &&
            !updatedOrder.items.some(
              (u) =>
                u.menu_item_id === oldItem.menu_item_id &&
                u.size_id === oldItem.size_id,
            ),
        );

        if (cancelledItems.length > 0) {
          const itemNames = cancelledItems
            .map((i) =>
              i.size_name !== "Regular"
                ? `${i.item_name} (${i.size_name})`
                : i.item_name,
            )
            .join(", ");

          pushNotification({
            id: `cancelled:${updatedOrder.id}:${Date.now()}`,
            message: `Table ${tableNum}: ${itemNames} cancelled`,
            variant: "warning" as const,
            tableId: updatedOrder.table_id,
          });
          setUnreadCounts((prev) => ({
            ...prev,
            [updatedOrder.table_id]: (prev[updatedOrder.table_id] ?? 0) + 1,
          }));
        }
      }

      // Kitchen fallback: if this UPDATE is the first time kitchen is seeing
      // this order (INSERT was silently dropped by Supabase for non-owner users),
      // show a "new order" notification so kitchen knows to start preparing.
      if (
        (role === "kitchen" || role === "waiter") &&
        !existingOrder &&
        updatedOrder.payment_status !== "completed"
      ) {
        pushNotification({
          id: `insert:${updatedOrder.id}:${Date.now()}`,
          message: `New order at Table ${tableNum}`,
          variant: "info" as const,
          sound: "new-order" as const,
          tableId: updatedOrder.table_id,
        });
        setUnreadCounts((prev) => ({
          ...prev,
          [updatedOrder.table_id]: (prev[updatedOrder.table_id] ?? 0) + 1,
        }));
      }

      // Detect: any individual item that just became ready
      if (existingOrder && (role === "waiter" || role === "restaurant-owner")) {
        const newlyReady = updatedOrder.items.filter((updatedItem) => {
          const old = existingOrder.items.find(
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
          });
          setUnreadCounts((prev) => ({
            ...prev,
            [updatedOrder.table_id]: (prev[updatedOrder.table_id] ?? 0) + 1,
          }));
        }
      }

      // Detect: payment just completed
      const justPaid =
        existingOrder?.payment_status !== "completed" &&
        updatedOrder.payment_status === "completed";

      if (justPaid && (role === "kitchen" || role === "waiter")) {
        pushNotification({
          id: `paid:${updatedOrder.id}:${Date.now()}`,
          message: `Table ${tableNum}: payment received`,
          variant: "success" as const,
          sound: "payment" as const,
          tableId: updatedOrder.table_id,
        });
      }

      // Remove paid orders from the active view, otherwise update in place
      setTables((prev) =>
        sortTables(
          prev.map((t) => {
            if (t.id !== updatedOrder.table_id) return t;
            return {
              ...t,
              active_order:
                updatedOrder.payment_status === "completed"
                  ? null
                  : updatedOrder,
            };
          }),
        ),
      );
    },
    [role, pushNotification],
  );

  useOrderRealtime({
    businessId,
    onInsert: handleOrderInsert,
    onUpdate: handleOrderUpdate,
  });

  const handleTableOpen = useCallback((tableId: string) => {
    setUnreadCounts((prev) => {
      if (!prev[tableId]) return prev;
      const next = { ...prev };
      delete next[tableId];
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

  if (isLoading) return <OrderLoading />;
  if (error) return <OrderError message={error} onRetry={fetchData} />;

  return (
    <div className="p-6 space-y-6">
      {/* Page header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">
            Order Management
          </h1>
          <p className="text-muted-foreground">
            {activePanel
              ? "Adding order"
              : `${tables.filter((t) => t.active_order).length} of ${
                  tables.length
                } table${tables.length !== 1 ? "s" : ""} occupied`}
          </p>
        </div>
      </div>

      {/* Content */}
      <div className={activePanel ? "max-w-2xl mx-auto" : ""}>
        {activePanel && role !== "kitchen" ? (
          <AddOrderPanel
            tableId={activePanel.tableId}
            tableNumber={activePanel.tableNumber}
            existingOrder={activePanel.existingOrder}
            defaultGstRate={defaultGstRate}
            defaultServiceChargeRate={defaultServiceChargeRate}
            onBack={() => setActivePanel(null)}
            onOrderPlaced={handleOrderPlaced}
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
                onAddOrder={(tableId, tableNumber) =>
                  setActivePanel({ mode: "add", tableId, tableNumber })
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
                onAddOrder={(tableId, tableNumber) =>
                  setActivePanel({ mode: "add", tableId, tableNumber })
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
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
