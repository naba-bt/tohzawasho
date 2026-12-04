"use client";

import { useState } from "react";
import { Minus, Plus, Trash2, Check, CheckCheck, Circle, Clock } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { ItemStatus } from "@/lib/types/order";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export interface CartItem {
  line_id: string;
  menu_item_id: string;
  size_id: string;
  item_name: string;
  size_name: string;
  unit_price: number;
  quantity: number;
  status: ItemStatus;
}

interface OrderItemRowProps {
  index: number;
  item: CartItem;
  onQuantityChange: (lineId: string, delta: number) => void;
  onDelete: (lineId: string) => void;
}

function getStatusLabel(status: ItemStatus): string {
  if (status === "pending") return "Not started";
  if (status === "preparing") return "Preparing";
  if (status === "ready") return "Ready";
  return "Served";
}

// A shape for each state, so the badge is not told apart by colour alone.
function StatusIcon({ status }: { status: ItemStatus }) {
  const cls = "h-3 w-3";
  if (status === "pending") return <Circle className={cls} aria-hidden />;
  if (status === "preparing") return <Clock className={cls} aria-hidden />;
  if (status === "ready") return <Check className={cls} aria-hidden />;
  return <CheckCheck className={cls} aria-hidden />;
}

function getStatusClasses(status: ItemStatus): string {
  if (status === "pending") return "bg-gray-100 text-gray-700 border-gray-200";
  if (status === "preparing")
    return "bg-copper-100 text-copper-900 border-copper-200";
  if (status === "ready") return "bg-copper-900 text-white border-copper-900";
  return "bg-copper-50 text-primary-ink border-copper-200";
}

export default function OrderItemRow({
  index,
  item,
  onQuantityChange,
  onDelete,
}: OrderItemRowProps) {
  const [showConfirm, setShowConfirm] = useState(false);
  const isPendingItem = item.status === "pending";

  return (
    <>
      <Dialog
        open={isPendingItem && showConfirm}
        onOpenChange={(open) => {
          if (isPendingItem) setShowConfirm(open);
        }}
      >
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
            <Button size="touch"
              variant="outline"
              className="flex-1"
              onClick={() => setShowConfirm(false)}
            >
              Cancel
            </Button>
            <Button size="touch"
              variant="destructive"
              className="flex-1 bg-red-600 hover:bg-red-700 text-white border-0"
              onClick={() => {
                setShowConfirm(false);
                onDelete(item.line_id);
              }}
            >
              Remove
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <div className="py-2.5 border-b last:border-0">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <p className="text-sm font-medium min-w-0">
            {index}. {item.item_name}
            {item.size_name !== "Regular" && (
              <span className="text-muted-foreground font-normal ml-1 text-xs">
                ({item.size_name})
              </span>
            )}
          </p>
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full border",
              getStatusClasses(item.status),
            )}
          >
            <StatusIcon status={item.status} />
            {getStatusLabel(item.status)}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold tabular-nums text-primary-ink">
            Nu. {(item.unit_price * item.quantity).toFixed(2)}
          </span>

          {isPendingItem ? (
            <>
              <div className="flex items-center gap-1 ml-auto">
                <Button
                  variant="outline"
                  size="icon"
                  className="shrink-0"
                  onClick={() => onQuantityChange(item.line_id, -1)}
                  disabled={item.quantity <= 1}
                  aria-label={`Decrease quantity of ${item.item_name}`}
                >
                  <Minus className="h-4 w-4" />
                </Button>

                <span className="w-8 text-center text-sm font-medium tabular-nums">
                  {item.quantity}
                </span>

                <Button
                  variant="outline"
                  size="icon"
                  className="shrink-0"
                  onClick={() => onQuantityChange(item.line_id, 1)}
                  aria-label={`Increase quantity of ${item.item_name}`}
                >
                  <Plus className="h-4 w-4" />
                </Button>
              </div>

              <Button
                variant="ghost"
                size="icon"
                className="shrink-0 text-red-600 hover:text-red-700 hover:bg-red-50"
                onClick={() => setShowConfirm(true)}
                aria-label={`Remove ${item.item_name}`}
              >
                <Trash2 className="h-4 w-4 text-red-600" />
              </Button>
            </>
          ) : (
            <span className="ml-auto text-xs font-medium text-muted-foreground">
              Qty: {item.quantity}
            </span>
          )}
        </div>
      </div>
    </>
  );
}
