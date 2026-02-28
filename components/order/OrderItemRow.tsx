"use client";

import { Minus, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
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
  return (
    <div className="py-2.5 border-b last:border-0">
      {/* Row 1: Serial + item name */}
      <p className="text-sm font-medium mb-1.5">
        {index}. {item.item_name}
        {item.size_name !== "Regular" && (
          <span className="text-muted-foreground font-normal ml-1 text-xs">
            ({item.size_name})
          </span>
        )}
      </p>

      {/* Row 2: Dynamic total + quantity controls + delete */}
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
          onClick={() => onDelete(item.size_id)}
          aria-label="Remove item"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
