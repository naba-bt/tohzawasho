"use client";

import { useState, useTransition, useRef, useEffect } from "react";
import { ArrowLeft, ShoppingBag } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import MenuSearchBar from "./MenuSearchBar";
import OrderItemRow, { CartItem } from "./OrderItemRow";
import SizePickerModal from "./SizePickerModal";
import { Order, MenuSearchResult } from "@/lib/types/order";
import { createOrder, updateOrder } from "@/lib/actions/order/actions";
import toast from "react-hot-toast";

interface AddOrderPanelProps {
  tableId: string;
  tableNumber: string;
  existingOrder?: Order | null; // provided in edit mode
  defaultGstRate: number;
  defaultServiceChargeRate: number;
  onBack: () => void;
  onOrderPlaced: () => void;
  /** Called instead of onOrderPlaced when saving an EDIT (no fetchData — realtime UPDATE handles state). */
  onOrderUpdated?: (tableId: string, orderId: string) => void;
}

export default function AddOrderPanel({
  tableId,
  tableNumber,
  existingOrder,
  defaultGstRate,
  defaultServiceChargeRate,
  onBack,
  onOrderPlaced,
  onOrderUpdated,
}: AddOrderPanelProps) {
  // Initialise cart from existing order in edit mode
  const [cartItems, setCartItems] = useState<CartItem[]>(
    existingOrder
      ? existingOrder.items.map((i) => ({
          menu_item_id: i.menu_item_id,
          size_id: i.size_id,
          item_name: i.item_name,
          size_name: i.size_name,
          unit_price: i.unit_price,
          quantity: i.quantity,
        }))
      : [],
  );
  const [specialNote, setSpecialNote] = useState(
    existingOrder?.special_note ?? "",
  );
  const [sizePickerItem, setSizePickerItem] = useState<MenuSearchResult | null>(
    null,
  );
  const [isPending, startTransition] = useTransition();
  const [showConfirm, setShowConfirm] = useState(false);

  // Scroll to the most recently added/incremented item
  const [lastAddedSizeId, setLastAddedSizeId] = useState<string | null>(null);
  const cartScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!lastAddedSizeId || !cartScrollRef.current) return;
    const el = cartScrollRef.current.querySelector(
      `[data-size-id="${lastAddedSizeId}"]`,
    );
    el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [lastAddedSizeId, cartItems]);

  // Called when an item is selected from the search bar
  const handleSearchSelect = (item: MenuSearchResult) => {
    if (item.has_multiple_sizes && item.sizes.length > 1) {
      setSizePickerItem(item);
    } else {
      // Single size — add directly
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
    setCartItems((prev) => {
      const existing = prev.find((c) => c.size_id === sizeId);
      if (existing) {
        return prev.map((c) =>
          c.size_id === sizeId ? { ...c, quantity: c.quantity + 1 } : c,
        );
      }
      return [
        ...prev,
        {
          menu_item_id: item.id,
          size_id: sizeId,
          item_name: item.name,
          size_name: sizeName,
          unit_price: price,
          quantity: 1,
        },
      ];
    });
    setLastAddedSizeId(sizeId);
  };

  const handleQuantityChange = (sizeId: string, delta: number) => {
    setCartItems((prev) =>
      prev
        .map((c) =>
          c.size_id === sizeId ? { ...c, quantity: c.quantity + delta } : c,
        )
        .filter((c) => c.quantity > 0),
    );
  };

  const handleDelete = (sizeId: string) => {
    setCartItems((prev) => prev.filter((c) => c.size_id !== sizeId));
  };

  const handlePlaceOrder = () => {
    if (cartItems.length === 0) {
      toast.error("Please add at least one item");
      return;
    }
    setShowConfirm(true);
  };

  const handleConfirm = () => {
    setShowConfirm(false);
    startTransition(async () => {
      const items = cartItems.map((c) => ({
        menu_item_id: c.menu_item_id,
        size_id: c.size_id,
        quantity: c.quantity,
      }));

      let result;
      if (existingOrder) {
        result = await updateOrder(existingOrder.id, {
          items,
          special_note: specialNote,
          gst_rate: defaultGstRate,
          service_charge_rate: defaultServiceChargeRate,
        });
      } else {
        result = await createOrder({
          table_id: tableId,
          items,
          special_note: specialNote,
          gst_rate: defaultGstRate,
          service_charge_rate: defaultServiceChargeRate,
        });
      }

      if (result.success) {
        toast.success(existingOrder ? "Order updated!" : "Order placed!");
        if (existingOrder && onOrderUpdated) {
          onOrderUpdated(tableId, existingOrder.id);
        } else {
          onOrderPlaced();
        }
      } else {
        toast.error(result.error ?? "Failed to place order");
      }
    });
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 pb-4 border-b mb-4">
        <button
          onClick={onBack}
          className="p-1 rounded-md hover:bg-muted transition-colors"
          aria-label="Go back"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <h2 className="font-semibold text-base leading-none flex-1">
          {existingOrder ? "Edit Order" : "Add Order"}
        </h2>
        <span className="inline-flex items-center rounded-md border border-primary/30 bg-primary/10 px-3 py-1 text-sm font-semibold text-primary">
          Table {tableNumber}
        </span>
      </div>

      {/* Search bar */}
      <div className="mb-4">
        <MenuSearchBar onSelect={handleSearchSelect} />
      </div>

      {/* Added items */}
      <div ref={cartScrollRef} className="flex-1 overflow-y-auto min-h-0">
        {cartItems.length > 0 ? (
          <div className="border rounded-lg p-3 mb-4">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
              Added items
            </p>
            {cartItems.map((item, idx) => (
              <div key={item.size_id} data-size-id={item.size_id}>
                <OrderItemRow
                  index={idx + 1}
                  item={item}
                  onQuantityChange={handleQuantityChange}
                  onDelete={handleDelete}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
            <ShoppingBag className="h-10 w-10 mb-3 opacity-30" />
            <p className="text-sm">No items added yet</p>
            <p className="text-xs mt-1">Search the menu above to add items</p>
          </div>
        )}

        {/* Special note */}
        <div className="mb-4">
          <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
            Special note (optional)
          </label>
          <textarea
            value={specialNote}
            onChange={(e) => setSpecialNote(e.target.value)}
            placeholder="e.g. Less spicy, extra sauce, no onions..."
            rows={3}
            className="w-full rounded-lg border bg-background px-3 py-2 text-base sm:text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 resize-none"
          />
          <p className="text-xs text-muted-foreground mt-1">
            Separate multiple notes with a comma — e.g.{" "}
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
            ? "Placing..."
            : existingOrder
              ? "Update Order"
              : "Place Order"}
        </Button>
      </div>

      {/* Confirmation Dialog */}
      {showConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-background rounded-xl shadow-xl p-6 max-w-sm w-full mx-4">
            <h3 className="font-semibold text-base mb-2">
              {existingOrder ? "Update order?" : "Place order?"}
            </h3>
            <p className="text-sm text-muted-foreground mb-4">
              <span className="font-medium">{cartItems.length} item(s)</span>{" "}
              for Table {tableNumber}
            </p>
            {specialNote &&
              (() => {
                const notes = specialNote
                  .split(/[,\n]+/)
                  .map((n) => n.trim())
                  .filter(Boolean);
                return (
                  <div className="mb-4 flex gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-800 dark:bg-amber-900/20">
                    <span className="mt-0.5 text-amber-500 shrink-0">
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                      </svg>
                    </span>
                    <ul className="text-xs font-medium text-amber-800 dark:text-amber-300 leading-snug space-y-0.5 list-none">
                      {notes.map((note, i) => (
                        <li key={i}>• {note}</li>
                      ))}
                    </ul>
                  </div>
                );
              })()}
            <div className="flex gap-3">
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => setShowConfirm(false)}
              >
                Cancel
              </Button>
              <Button
                className="flex-1"
                onClick={handleConfirm}
                disabled={isPending}
              >
                {isPending ? "Placing..." : "Confirm"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Size picker */}
      <SizePickerModal
        item={sizePickerItem}
        onSelect={handleSizeSelect}
        onClose={() => setSizePickerItem(null)}
      />
    </div>
  );
}
