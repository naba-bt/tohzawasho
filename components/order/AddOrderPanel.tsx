"use client";

import { useState, useTransition, useRef, useEffect, useMemo } from "react";
import { ArrowLeft, ShoppingBag } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import MenuSearchBar from "./MenuSearchBar";
import MenuPicker from "./MenuPicker";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import OrderItemRow, { CartItem } from "./OrderItemRow";
import SizePickerModal from "./SizePickerModal";
import { Order, MenuSearchResult } from "@/lib/types/order";
import { createOrder, updateOrder } from "@/lib/actions/order/actions";
import { attempt } from "@/lib/client/stale-build";
import { browserDraftStorage, clearOrderDraft, loadOrderDraft, saveOrderDraft, type DraftItem } from "@/lib/client/order-draft";
import toast from "react-hot-toast";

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
}

function makeItemKey(menuItemId: string, sizeId: string): string {
  return `${menuItemId}::${sizeId}`;
}

function makeLineId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildRequestItems(
  cartItems: CartItem[],
): Array<{ menu_item_id: string; size_id: string; quantity: number }> {
  const grouped = new Map<
    string,
    { menu_item_id: string; size_id: string; quantity: number }
  >();

  for (const item of cartItems) {
    if (item.quantity <= 0) continue;
    const key = makeItemKey(item.menu_item_id, item.size_id);
    const existing = grouped.get(key);
    if (existing) {
      existing.quantity += item.quantity;
      continue;
    }
    grouped.set(key, {
      menu_item_id: item.menu_item_id,
      size_id: item.size_id,
      quantity: item.quantity,
    });
  }

  return [...grouped.values()];
}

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
  // If the tappable menu cannot load at all, the typed search stays available.
  const [pickerFailed, setPickerFailed] = useState(false);

  // What the cart looked like when the panel opened, to tell whether leaving would lose anything.
  const [initialSignature] = useState(() =>
    JSON.stringify([
      (existingOrder?.items ?? []).map((i) => `${i.menu_item_id}:${i.size_id}:${i.status}:${i.quantity}`),
      existingOrder?.special_note ?? "",
    ]),
  );
  const currentSignature = JSON.stringify([
    cartItems.map((i) => `${i.menu_item_id}:${i.size_id}:${i.status}:${i.quantity}`),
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
          makeItemKey(c.menu_item_id, c.size_id) === key,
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
      const items = buildRequestItems(cartItems);

      // The realtime INSERT can arrive before a new order's request resolves, so flag it first
      if (!existingOrder) onOrderSubmitting?.(tableId);
      requestIdRef.current ??= crypto.randomUUID();
      const requestId = requestIdRef.current;
      const called = await attempt(() =>
        existingOrder
          ? updateOrder(existingOrder.id, { items, special_note: specialNote })
          : createOrder({ table_id: tableId, items, special_note: specialNote, client_request_id: requestId, ...(newBill ? { new_bill: true } : {}) }),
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
        toast.success(existingOrder ? "Order updated!" : "Order placed!");
        if (existingOrder && onOrderUpdated) {
          onOrderUpdated(tableId, existingOrder.id);
        } else {
          onOrderPlaced();
        }
      } else {
        if (!existingOrder) onOrderFailed?.();
        toast.error(result.error ?? "Failed to place order");
      }
    });
  };

  const editableItems = existingOrder
    ? cartItems.filter((item) => item.status === "pending")
    : cartItems;
  const lockedItems = existingOrder
    ? cartItems.filter((item) => item.status !== "pending")
    : [];

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 pb-4 border-b mb-4">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={handleBack}
          aria-label="Back to tables"
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <h2 className="font-semibold text-base leading-none flex-1">
          {existingOrder ? "Edit Order" : newBill ? "Add Order · new bill" : "Add Order"}
        </h2>
        <span className="inline-flex items-center rounded-md border border-primary/30 bg-primary/10 px-3 py-1 text-sm font-semibold text-primary-ink">
          Table {tableNumber}
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
      {/* Menu: tap a dish to add it */}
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

      <div className="flex min-w-0 flex-col">
      {/* Added items */}
      <div ref={cartScrollRef} className="flex-1 min-h-0">
        {cartItems.length > 0 ? (
          <div className="border rounded-lg p-3 mb-4">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
              Added items
            </p>
            {existingOrder && (
              <p className="text-xs text-muted-foreground mb-2">
                Only <span className="font-medium">Not started</span> items can
                be edited or removed.
              </p>
            )}
            {editableItems.map((item, idx) => (
              <div key={item.line_id} data-line-id={item.line_id}>
                <OrderItemRow
                  index={idx + 1}
                  item={item}
                  onQuantityChange={handleQuantityChange}
                  onDelete={handleDelete}
                />
              </div>
            ))}
            {existingOrder && lockedItems.length > 0 && (
              <>
                <div className="my-3 flex items-center gap-3">
                  <div className="h-px flex-1 bg-border" />
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Completed or In Progress
                  </p>
                  <div className="h-px flex-1 bg-border" />
                </div>
                {lockedItems.map((item, idx) => (
                  <div key={item.line_id} data-line-id={item.line_id}>
                    <OrderItemRow
                      index={editableItems.length + idx + 1}
                      item={item}
                      onQuantityChange={handleQuantityChange}
                      onDelete={handleDelete}
                    />
                  </div>
                ))}
              </>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
            <ShoppingBag className="h-10 w-10 mb-3 opacity-30" />
            <p className="text-sm">No items added yet</p>
            <p className="text-sm mt-1">Tap a dish to add it</p>
          </div>
        )}

        {/* Special note */}
        <div className="mb-4">
          <label
            htmlFor="order-special-note"
            className="text-sm font-medium text-muted-foreground mb-1.5 block"
          >
            Special note (optional)
          </label>
          <textarea
            id="order-special-note"
            value={specialNote}
            onChange={(e) => setSpecialNote(e.target.value)}
            placeholder="e.g. Less spicy, extra sauce, no onions..."
            rows={3}
            className="w-full rounded-lg border bg-background px-3 py-2 text-base sm:text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 resize-none"
          />
          <p className="text-xs text-muted-foreground mt-1">
            Separate multiple notes with a comma - e.g.{" "}
            <span className="italic">Less spicy, no onions</span>
          </p>
        </div>
      </div>

      {/* Place order button */}
      <div className="pt-4 border-t">
        <Button
          className="w-full"
          disabled={cartItems.length === 0 || isPending}
          onClick={handlePlaceOrder}
        >
          {isPending
            ? existingOrder
              ? "Updating..."
              : "Placing..."
            : existingOrder
              ? "Update Order"
              : "Place Order"}
        </Button>
      </div>

      </div>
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
            : "They have not been sent to the kitchen yet."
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

      {/* Size picker */}
      <SizePickerModal
        item={sizePickerItem}
        onSelect={handleSizeSelect}
        onClose={() => setSizePickerItem(null)}
      />
    </div>
  );
}
