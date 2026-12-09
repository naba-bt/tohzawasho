"use client";

import { useState, useTransition, useRef, useEffect, useMemo } from "react";
import { ArrowLeft, Plus, ShoppingBag } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import MenuSearchBar from "./MenuSearchBar";
import MenuPicker from "./MenuPicker";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { BellSlot } from "@/components/owner-nav/pinned-bell";
import OrderItemRow, { CartItem } from "./OrderItemRow";
import SizePickerModal from "./SizePickerModal";
import { Order, MenuSearchResult } from "@/lib/types/order";
import { createOrder, getOrder, getTablesWithOrderStatus, updateOrder } from "@/lib/actions/order/actions";
import { billsOf } from "@/lib/utils/table-bills";
import { attempt } from "@/lib/client/stale-build";
import { countByDish, mergeEdit } from "@/lib/utils/order-edit";
import { browserDraftStorage, clearOrderDraft, loadOrderDraft, saveOrderDraft, type DraftItem } from "@/lib/client/order-draft";
import toast from "react-hot-toast";
import { formatNu } from "@/lib/utils/menu-price";

interface AddOrderPanelProps {
  tableId: string;
  tableNumber: string;
  existingOrder?: Order | null; // provided in edit mode
  /** The order is for a group of its own beside the bills already at the table (plan next-party 3.4, D30). */
  newBill?: boolean;
  onBack: () => void;
  onOrderPlaced: () => void;
  /** Called just before a NEW order is sent, so the page can ignore this device's own realtime INSERT. */
  onOrderSubmitting?: (tableId: string) => void;
  /** Called when a NEW order was not created, so the page stops ignoring realtime INSERTs for the table. */
  onOrderFailed?: () => void;
  /** Called instead of onOrderPlaced when saving an EDIT (no fetchData - realtime UPDATE handles state). */
  onOrderUpdated?: (tableId: string, orderId: string) => void;
  /** Owners can jump to the Menu page from the empty picker. */
  canEditMenu?: boolean;
  /** May add a dish already preparing, ready or served (order:add-with-status). */
  canSetStatus?: boolean;
  /** Takeaway is switched on: a dish can be marked to go (packed for the guest to take away). */
  canToGo?: boolean;
}

function makeItemKey(menuItemId: string, sizeId: string, toGo = false): string {
  return toGo ? `${menuItemId}::${sizeId}::go` : `${menuItemId}::${sizeId}`;
}

function makeLineId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// Dishes the owner chose to add already preparing, ready or served: sent apart from the dishes still to be made.
function buildStartedItems(
  cartItems: CartItem[],
): Array<{ menu_item_id: string; size_id: string; quantity: number; status: "preparing" | "ready" | "served" }> {
  const grouped = new Map<string, { menu_item_id: string; size_id: string; quantity: number; status: "preparing" | "ready" | "served" }>();
  for (const item of cartItems) {
    if (item.quantity <= 0 || !item.startAs) continue;
    const key = `${makeItemKey(item.menu_item_id, item.size_id)}|${item.startAs}`;
    const existing = grouped.get(key);
    if (existing) existing.quantity += item.quantity;
    else grouped.set(key, { menu_item_id: item.menu_item_id, size_id: item.size_id, quantity: item.quantity, status: item.startAs });
  }
  return [...grouped.values()];
}

function buildRequestItems(
  cartItems: CartItem[],
): Array<{ menu_item_id: string; size_id: string; quantity: number; to_go?: true }> {
  const grouped = new Map<
    string,
    { menu_item_id: string; size_id: string; quantity: number; to_go?: true }
  >();

  for (const item of cartItems) {
    if (item.quantity <= 0 || item.startAs) continue;
    const key = makeItemKey(item.menu_item_id, item.size_id, item.to_go === true);
    const existing = grouped.get(key);
    if (existing) {
      existing.quantity += item.quantity;
      continue;
    }
    grouped.set(key, {
      menu_item_id: item.menu_item_id,
      size_id: item.size_id,
      quantity: item.quantity,
      ...(item.to_go ? { to_go: true as const } : {}),
    });
  }

  return [...grouped.values()];
}

const ALREADY_HAS_ORDER = /already has an active order/i;

export default function AddOrderPanel({
  tableId,
  tableNumber,
  existingOrder,
  newBill = false,
  onBack,
  onOrderPlaced,
  onOrderUpdated,
  onOrderSubmitting,
  onOrderFailed,
  canEditMenu = false,
  canSetStatus = false,
  canToGo = false,
}: AddOrderPanelProps) {
  // A new order that was started and not sent (the page was reloaded, for instance by the "An update is ready"
  // banner) is given back. An edit always starts again from the order as the server has it.
  const [restored] = useState(() => (existingOrder ? null : loadOrderDraft(browserDraftStorage(), tableId)));
  // Initialise cart from existing order in edit mode (including status)
  const [cartItems, setCartItems] = useState<CartItem[]>(
    existingOrder
      ? existingOrder.items.map((i, index) => ({
          line_id:
            i.line_id ??
            `existing-${index}-${i.menu_item_id}-${i.size_id}-${i.status}`,
          menu_item_id: i.menu_item_id,
          size_id: i.size_id,
          item_name: i.item_name,
          size_name: i.size_name,
          unit_price: i.unit_price,
          quantity: i.quantity,
          status: i.status,
          ...(i.to_go ? { to_go: true as const } : {}),
        }))
      : (restored?.items ?? []),
  );
  const [specialNote, setSpecialNote] = useState(
    existingOrder?.special_note ?? restored?.note ?? "",
  );
  const [sizePickerItem, setSizePickerItem] = useState<MenuSearchResult | null>(
    null,
  );
  const [isPending, startTransition] = useTransition();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // Someone else started an order at this table while this one was being put together.
  const [tableTaken, setTableTaken] = useState(false);
  // The order as it was when the panel opened, to tell this person's change from what others changed since.
  const [startCounts] = useState(() => countByDish(existingOrder?.items ?? []));
  // If the tappable menu cannot load at all, the typed search stays available.
  const [pickerFailed, setPickerFailed] = useState(false);
  // The note box opens on "Add a note", or straight away when the order already has one.
  const [noteOpen, setNoteOpen] = useState(() => Boolean(existingOrder?.special_note ?? restored?.note));

  // What the cart looked like when the panel opened, to tell whether leaving would lose anything.
  const [initialSignature] = useState(() =>
    JSON.stringify([
      (existingOrder?.items ?? []).map((i) => `${i.menu_item_id}:${i.size_id}:${i.status}:${i.quantity}${i.to_go ? ":go" : ""}`),
      existingOrder?.special_note ?? "",
    ]),
  );
  const currentSignature = JSON.stringify([
    cartItems.map((i) => `${i.menu_item_id}:${i.size_id}:${i.status}:${i.quantity}${i.to_go ? ":go" : ""}${i.startAs ? `:${i.startAs}` : ""}`),
    specialNote,
  ]);
  const hasUnsavedChanges = currentSignature !== initialSignature;
  const unitCount = cartItems.reduce((n, i) => n + i.quantity, 0);

  const handleBack = () => {
    if (hasUnsavedChanges && !isPending) {
      setConfirmDiscard(true);
      return;
    }
    onBack();
  };

  // A table that already has an order has nothing unsent to give back. A draft that is still stored here belongs to an
  // order whose answer was lost and which did go through; it must not come back later for the next party at this table.
  useEffect(() => {
    if (existingOrder) clearOrderDraft(browserDraftStorage(), tableId);
  }, [existingOrder, tableId]);

  // Keep the unsent cart of a new order, so a reload does not lose it. Forgotten when it is sent or discarded.
  useEffect(() => {
    if (existingOrder) return;
    saveOrderDraft(browserDraftStorage(), tableId, {
      items: cartItems.filter((i) => i.status === "pending") as DraftItem[],
      note: specialNote,
    });
  }, [cartItems, specialNote, existingOrder, tableId]);
  const toldRestored = useRef(false);
  useEffect(() => {
    if (restored && !toldRestored.current) {
      toldRestored.current = true;
      toast(`Your unsent order for Table ${tableNumber} is back.`, { duration: 5000 });
    }
  }, [restored, tableNumber]);

  // How many of each dish are in the order, for the badge on its tile
  const quantities = useMemo(() => {
    const byItem: Record<string, number> = {};
    for (const c of cartItems) byItem[c.menu_item_id] = (byItem[c.menu_item_id] ?? 0) + c.quantity;
    return byItem;
  }, [cartItems]);

  // Scroll to the most recently added/incremented line
  const [lastAddedLineId, setLastAddedLineId] = useState<string | null>(null);
  const cartScrollRef = useRef<HTMLDivElement>(null);

  // One key per place-order attempt. If the answer is lost and the button is pressed again, the same
  // key makes the server return the first order instead of failing or creating a second one. Changing
  // the cart or the note is a different order, so it gets a new key.
  const requestIdRef = useRef<string | null>(null);
  useEffect(() => {
    requestIdRef.current = null;
  }, [cartItems, specialNote]);

  useEffect(() => {
    if (!lastAddedLineId || !cartScrollRef.current) return;
    const el = cartScrollRef.current.querySelector(
      `[data-line-id="${lastAddedLineId}"]`,
    );
    el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [lastAddedLineId, cartItems]);

  // Called when an item is selected from the search bar
  const handleSearchSelect = (item: MenuSearchResult) => {
    if (item.has_multiple_sizes && item.sizes.length > 1) {
      setSizePickerItem(item);
    } else {
      // Single size - add directly
      const size = item.sizes[0];
      if (!size) return;
      addToCart(item, size.id, size.size_name, size.price);
    }
  };

  // Called from SizePickerModal
  const handleSizeSelect = (
    item: MenuSearchResult,
    sizeId: string,
    sizeName: string,
    price: number,
  ) => {
    addToCart(item, sizeId, sizeName, price);
    setSizePickerItem(null);
  };

  const addToCart = (
    item: MenuSearchResult,
    sizeId: string,
    sizeName: string,
    price: number,
  ) => {
    const key = makeItemKey(item.id, sizeId);
    let updatedLineId: string | null = null;

    setCartItems((prev) => {
      // Only merge into an existing pending line.
      const editableLine = prev.find(
        (c) =>
          c.status === "pending" &&
          !c.startAs &&
          makeItemKey(c.menu_item_id, c.size_id, c.to_go === true) === key,
      );

      if (editableLine) {
        updatedLineId = editableLine.line_id;
        return prev.map((c) =>
          c.line_id === editableLine.line_id
            ? { ...c, quantity: c.quantity + 1 }
            : c,
        );
      }

      const lineId = makeLineId("new");
      updatedLineId = lineId;
      return [
        ...prev,
        {
          line_id: lineId,
          menu_item_id: item.id,
          size_id: sizeId,
          item_name: item.name,
          size_name: sizeName,
          unit_price: price,
          quantity: 1,
          status: "pending",
        },
      ];
    });

    if (updatedLineId) setLastAddedLineId(updatedLineId);
  };

  const handleQuantityChange = (lineId: string, delta: number) => {
    setCartItems((prev) =>
      prev
        .map((c) => {
          if (c.line_id !== lineId) return c;
          if (c.status !== "pending") return c;
          return { ...c, quantity: c.quantity + delta };
        })
        .filter((c) => c.quantity > 0),
    );
  };

  // A dish saved already preparing, ready or served is not packed to go (it is being eaten now), so choosing a status clears the mark.
  const handleStartAs = (lineId: string, status: CartItem["startAs"]) => {
    setCartItems((prev) =>
      prev.map((c) => {
        if (c.line_id !== lineId) return c;
        return { ...c, ...(status ? { to_go: undefined } : {}), startAs: status };
      }),
    );
  };

  // Marks a whole line to go, or not. A line that then matches another not-started line of the same dish and size is
  // joined to it, so a dish never sits in the order twice with the same meaning.
  const handleToGo = (lineId: string, on: boolean) => {
    setCartItems((prev) => {
      const line = prev.find((c) => c.line_id === lineId);
      if (!line || line.status !== "pending" || line.startAs) return prev;
      const twin = prev.find(
        (c) =>
          c.line_id !== lineId &&
          c.status === "pending" &&
          !c.startAs &&
          makeItemKey(c.menu_item_id, c.size_id, c.to_go === true) === makeItemKey(line.menu_item_id, line.size_id, on),
      );
      if (twin) {
        return prev
          .filter((c) => c.line_id !== lineId)
          .map((c) => (c.line_id === twin.line_id ? { ...c, quantity: c.quantity + line.quantity } : c));
      }
      return prev.map((c) => {
        if (c.line_id !== lineId) return c;
        return { ...c, to_go: on ? (true as const) : undefined };
      });
    });
  };

  const handleDelete = (lineId: string) => {
    setCartItems((prev) =>
      prev.filter((c) => !(c.line_id === lineId && c.status === "pending")),
    );
  };

  const handlePlaceOrder = () => {
    if (cartItems.length === 0) {
      toast.error("Please add at least one item");
      return;
    }

    startTransition(async () => {
      let items = buildRequestItems(cartItems);
      const startedItems = canSetStatus ? buildStartedItems(cartItems) : [];
      let othersChanged = false;

      // An edit is put on top of the order as it is now, so dishes others added while it was open are kept.
      if (existingOrder) {
        const read = await attempt(() => getOrder(existingOrder.id));
        if (!read.ok) {
          if (!read.stale) toast.error("We could not reach the server. Your changes are still here: try again.");
          return;
        }
        if (!read.value.success || !read.value.order) {
          toast.error(read.value.error ?? "We could not read this order. Try again.");
          return;
        }
        const merged = mergeEdit(startCounts, countByDish(items), countByDish(read.value.order.items));
        items = merged.items;
        othersChanged = merged.othersChanged;
      }

      // The realtime INSERT can arrive before a new order's request resolves, so flag it first
      if (!existingOrder) onOrderSubmitting?.(tableId);
      requestIdRef.current ??= crypto.randomUUID();
      const requestId = requestIdRef.current;
      const called = await attempt(() =>
        existingOrder
          ? updateOrder(existingOrder.id, { items, special_note: specialNote, ...(startedItems.length ? { started_items: startedItems, client_request_id: requestId } : {}) })
          : createOrder({ table_id: tableId, items: [...items, ...startedItems], special_note: specialNote, client_request_id: requestId, ...(newBill ? { new_bill: true } : {}) }),
      );
      if (!called.ok) {
        // The cart stays as it is (and saved). An old build is told by the update banner; otherwise the answer was
        // lost, and pressing the button again is safe: the same key returns the first order instead of a second one.
        if (!existingOrder) onOrderFailed?.();
        if (!called.stale) toast.error("We could not confirm that. Press the button again: it will not be done twice.");
        return;
      }
      const result = called.value;

      if (result.success) {
        requestIdRef.current = null;
        if (!existingOrder) clearOrderDraft(browserDraftStorage(), tableId);
        toast.success(
          !existingOrder
            ? "Order placed!"
            : othersChanged
              ? "Order updated. Dishes someone else added while you edited are kept."
              : "Order updated!",
          { duration: othersChanged ? 6000 : undefined },
        );
        if (existingOrder && onOrderUpdated) {
          onOrderUpdated(tableId, existingOrder.id);
        } else {
          onOrderPlaced();
        }
      } else {
        if (!existingOrder) onOrderFailed?.();
        // Two people started this table at once and the other was first: offer to add these dishes to their order
        // rather than lose the cart.
        if (!existingOrder && ALREADY_HAS_ORDER.test(result.error ?? "")) setTableTaken(true);
        else toast.error(result.error ?? "Failed to place order");
      }
    });
  };

  // Puts this cart into the order someone else started at the table a moment ago.
  const addToTheirOrder = () => {
    setTableTaken(false);
    startTransition(async () => {
      const found = await attempt(() => getTablesWithOrderStatus());
      if (!found.ok) {
        if (!found.stale) toast.error("We could not reach the server. Your dishes are still here: try again.");
        return;
      }
      // The bill someone started a moment ago: the newest one at the table.
      const table = found.value.success ? found.value.tables?.find((t) => t.id === tableId) : undefined;
      const order = table
        ? [...billsOf(table)].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0]
        : undefined;
      if (!order) {
        // Their order was paid or cancelled in the meantime: the table is free again.
        toast("That order has closed. Press Place Order to send yours.");
        return;
      }
      const merged = mergeEdit(new Map(), countByDish(buildRequestItems(cartItems)), countByDish(order.items));
      const note = [...new Set([order.special_note, specialNote].map((n) => n?.trim()).filter(Boolean))].join(", ");
      const startedItems = canSetStatus ? buildStartedItems(cartItems) : [];
      requestIdRef.current ??= crypto.randomUUID();
      const requestId = requestIdRef.current;
      const saved = await attempt(() => updateOrder(order.id, { items: merged.items, special_note: note, ...(startedItems.length ? { started_items: startedItems, client_request_id: requestId } : {}) }));
      if (!saved.ok) {
        if (!saved.stale) toast.error("We could not confirm that. Look at the table before you try again.");
        return;
      }
      if (!saved.value.success) {
        toast.error(saved.value.error ?? "Failed to add the dishes");
        return;
      }
      clearOrderDraft(browserDraftStorage(), tableId);
      toast.success(`Added to the order at Table ${tableNumber}.`);
      onOrderPlaced();
    });
  };

  const editableItems = existingOrder
    ? cartItems.filter((item) => item.status === "pending")
    : cartItems;
  const lockedItems = existingOrder
    ? cartItems.filter((item) => item.status !== "pending")
    : [];

  const subtotal = cartItems.reduce((n, i) => n + i.unit_price * i.quantity, 0);
  const notStarted = editableItems.reduce((n, i) => n + i.quantity, 0);
  const buttonLabel = isPending
    ? existingOrder
      ? "Updating..."
      : "Placing..."
    : existingOrder
      ? hasUnsavedChanges
        ? "Update order"
        : "No changes yet"
      : "Place order";

  return (
    <div className="flex flex-col pb-28 lg:pb-0">
      {/* The page's one heading while an order is open (the Orders title steps aside): the table, and what is being done
          to it. Back is beside it, where the eye starts. */}
      <header className="mb-5 flex items-start gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="-ml-2 mt-0.5 size-11 shrink-0 md:size-9 coarse:size-11"
          onClick={handleBack}
          aria-label="Back to tables"
        >
          <ArrowLeft className="size-5" />
        </Button>
        <div className="min-w-0">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Table {tableNumber}</h1>
          <p className="text-sm text-muted-foreground">
            {existingOrder
              ? notStarted > 0
                ? `Add dishes, or change the ${notStarted} not started yet`
                : "Add dishes · the rest is already sent"
              : newBill
                ? "New bill for the next group · tap a dish to add it"
                : "New order · tap a dish to add it"}
          </p>
        </div>
        {/* The alerts bell at the heading's end, so it scrolls with it instead of floating over the order column. */}
        <div className="ml-auto shrink-0">
          <BellSlot />
        </div>
      </header>

      {/* The menu takes the width; the order sits at the right at a fixed width and stays in view while the menu scrolls. */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start xl:grid-cols-[minmax(0,1fr)_25rem]">
        <div className="min-w-0">
          {pickerFailed ? (
            <MenuSearchBar onSelect={handleSearchSelect} />
          ) : (
            <MenuPicker
              onPick={handleSearchSelect}
              quantities={quantities}
              canEditMenu={canEditMenu}
              onLoadFailed={() => setPickerFailed(true)}
            />
          )}
        </div>

        <section
          aria-label="This order"
          className="flex min-w-0 flex-col rounded-xl border bg-card lg:sticky lg:top-4 lg:max-h-[calc(100dvh-7rem)]"
        >
          <div className="flex items-baseline justify-between gap-3 border-b px-4 py-3">
            <h2 className="text-base font-semibold">This order</h2>
            {unitCount > 0 && (
              <span className="text-sm text-muted-foreground tabular-nums">
                {unitCount} {unitCount === 1 ? "dish" : "dishes"}
              </span>
            )}
          </div>

          <div ref={cartScrollRef} className="min-h-0 flex-1 overflow-y-auto px-4">
            {cartItems.length > 0 ? (
              <>
                {/* Editing, with nothing new yet: say where new dishes come from, above what the kitchen already has. */}
                {existingOrder && editableItems.length === 0 && (
                  <p className="mt-3 rounded-lg border border-dashed px-3 py-3 text-center text-sm text-muted-foreground">
                    Tap a dish on the menu to add it to this order.
                  </p>
                )}
                <div className="divide-y">
                  {editableItems.map((item) => (
                    <div key={item.line_id} data-line-id={item.line_id}>
                      <OrderItemRow
                        item={item}
                        onQuantityChange={handleQuantityChange}
                        onDelete={handleDelete}
                        onToGo={canToGo ? handleToGo : undefined}
                        onStartAs={canSetStatus ? handleStartAs : undefined}
                      />
                    </div>
                  ))}
                </div>
                {existingOrder && lockedItems.length > 0 && (
                  <>
                    {/* Started dishes cannot change: they show where the kitchen is with them instead of buttons. */}
                    <p className="mb-1 mt-3 text-xs font-medium text-muted-foreground">Already sent</p>
                    <div className="divide-y">
                      {lockedItems.map((item) => (
                        <div key={item.line_id} data-line-id={item.line_id}>
                          <OrderItemRow item={item} onQuantityChange={handleQuantityChange} onDelete={handleDelete} />
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </>
            ) : (
              <div className="flex flex-col items-center justify-center py-10 text-center text-muted-foreground">
                <ShoppingBag className="mb-3 size-9 opacity-30" aria-hidden />
                <p className="text-sm font-medium text-foreground">No dishes yet</p>
                <p className="mt-0.5 text-sm">Tap a dish on the menu to add it.</p>
              </div>
            )}

            {/* The note: a link until it is wanted, so an order without one has no empty box. */}
            <div className="py-3">
              {noteOpen ? (
                <>
                  <label htmlFor="order-special-note" className="mb-1.5 block text-sm font-medium">
                    Note for the kitchen or bar
                  </label>
                  <textarea
                    id="order-special-note"
                    value={specialNote}
                    onChange={(e) => setSpecialNote(e.target.value)}
                    placeholder="e.g. Less spicy, no onions"
                    rows={2}
                    autoFocus={!specialNote}
                    className="w-full resize-none rounded-lg border bg-background px-3 py-2 text-base placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 md:text-sm"
                  />
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setNoteOpen(true)}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-md text-sm font-medium text-primary-ink hover:underline md:min-h-9 coarse:min-h-11"
                >
                  <Plus className="size-4" aria-hidden />
                  Add a note
                </button>
              )}
            </div>
          </div>

          {/* What it comes to, and the one button. Pinned to the bottom of the panel; on a phone to the bottom of the
              screen, so it is there whatever is scrolled. The bill adds GST and the service charge on top. */}
          <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background px-4 py-3 shadow-[0_-4px_12px_rgba(60,40,20,0.06)] lg:static lg:z-auto lg:rounded-b-xl lg:bg-card lg:shadow-none">
            <div className="mb-2.5 flex items-baseline justify-between gap-3">
              <span className="text-sm text-muted-foreground">Subtotal</span>
              <span className="text-base font-semibold tabular-nums">{formatNu(subtotal)}</span>
            </div>
            <Button
              className="h-11 w-full"
              disabled={cartItems.length === 0 || isPending || (!!existingOrder && !hasUnsavedChanges)}
              onClick={handlePlaceOrder}
            >
              {buttonLabel}
            </Button>
          </div>
        </section>
      </div>

      <ConfirmDialog
        open={confirmDiscard}
        title={
          existingOrder
            ? "Discard changes?"
            : `Discard ${unitCount} item${unitCount !== 1 ? "s" : ""}?`
        }
        description={
          existingOrder
            ? "Your changes to this order will not be saved. The order stays as it was."
            : "They have not been sent yet."
        }
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        destructive
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={() => {
          setConfirmDiscard(false);
          if (!existingOrder) clearOrderDraft(browserDraftStorage(), tableId);
          onBack();
        }}
      />

      <ConfirmDialog
        open={tableTaken}
        title={`Table ${tableNumber} already has an order`}
        description={`Someone started an order here a moment ago. Add your ${unitCount} ${unitCount === 1 ? "dish" : "dishes"} to it? Nothing has been sent yet.`}
        confirmLabel="Add to their order"
        cancelLabel="Not now"
        onCancel={() => setTableTaken(false)}
        onConfirm={addToTheirOrder}
      />

      {/* Size picker */}
      <SizePickerModal
        item={sizePickerItem}
        onSelect={handleSizeSelect}
        onClose={() => setSizePickerItem(null)}
      />
    </div>
  );
}
