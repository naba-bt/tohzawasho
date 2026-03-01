"use client";

import { useState } from "react";
import { Minus, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export interface CartItem {
  menu_item_id: string;
  size_id: string;
  item_name: string;
  size_name: string;
  unit_price: number;
  quantity: number;
}

interface OrderItemRowProps {
  index: number;
  item: CartItem;
  onQuantityChange: (sizeId: string, delta: number) => void;
  onDelete: (sizeId: string) => void;
}

export default function OrderItemRow({
  index,
  item,
  onQuantityChange,
  onDelete,
}: OrderItemRowProps) {
  const [showConfirm, setShowConfirm] = useState(false);

  return (
    <>
      <Dialog open={showConfirm} onOpenChange={setShowConfirm}>
        <DialogContent className="max-w-sm rounded-xl p-6" hideClose>
          <DialogHeader className="mb-1">
            <DialogTitle className="text-base font-semibold">
              Remove item?
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              Remove{" "}
              <span className="font-medium text-foreground">
                {item.item_name}
                {item.size_name !== "Regular" ? ` (${item.size_name})` : ""}
              </span>{" "}
              from the order?
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-3 mt-4">
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => setShowConfirm(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="flex-1 bg-red-600 hover:bg-red-700 text-white border-0"
              onClick={() => {
                setShowConfirm(false);
                onDelete(item.size_id);
              }}
            >
              Remove
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <div className="py-2.5 border-b last:border-0">
        <p className="text-sm font-medium mb-1.5">
          {index}. {item.item_name}
          {item.size_name !== "Regular" && (
            <span className="text-muted-foreground font-normal ml-1 text-xs">
              ({item.size_name})
            </span>
          )}
        </p>

        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold tabular-nums text-primary">
            Nu. {(item.unit_price * item.quantity).toFixed(2)}
          </span>

          <div className="flex items-center gap-1 ml-auto">
            <Button
              variant="outline"
              size="icon"
              className={cn(
                "h-7 w-7 shrink-0",
                item.quantity <= 1 && "opacity-50",
              )}
              onClick={() => onQuantityChange(item.size_id, -1)}
              disabled={item.quantity <= 1}
              aria-label="Decrease quantity"
            >
              <Minus className="h-3 w-3" />
            </Button>

            <span className="w-6 text-center text-sm font-medium tabular-nums">
              {item.quantity}
            </span>

            <Button
              variant="outline"
              size="icon"
              className="h-7 w-7 shrink-0"
              onClick={() => onQuantityChange(item.size_id, 1)}
              aria-label="Increase quantity"
            >
              <Plus className="h-3 w-3" />
            </Button>
          </div>

          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0 text-destructive hover:text-destructive hover:bg-destructive/10"
            onClick={() => setShowConfirm(true)}
            aria-label="Remove item"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </>
  );
}
