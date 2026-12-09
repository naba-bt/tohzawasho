"use client";

import { useState } from "react";
import { Minus, Plus, Trash2, Check, CheckCheck, ChevronDown, Circle, Clock, ShoppingBag } from "lucide-react";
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
import { formatNu } from "@/lib/utils/menu-price";

export interface CartItem {
  line_id: string;
  menu_item_id: string;
  size_id: string;
  item_name: string;
  size_name: string;
  unit_price: number;
  quantity: number;
  status: ItemStatus;
  /** Packed for the guest to take away. A dish to go and the same dish eaten here are two lines. */
  to_go?: true;
  /** Owner only: a new dish saved already preparing, ready or served (a wrong plate eaten at another table). */
  startAs?: "preparing" | "ready" | "served";
}

interface OrderItemRowProps {
  /** Kept for callers that still pass it; the list is not numbered. */
  index?: number;
  item: CartItem;
  onQuantityChange: (lineId: string, delta: number) => void;
  onDelete: (lineId: string) => void;
  /** Given when takeaway is switched on: lets a dish that has not started be marked to go (or not). */
  onToGo?: (lineId: string, on: boolean) => void;
  /** Given only to the owner: lets a new dish be saved with a status other than not started. */
  onStartAs?: (lineId: string, status: CartItem["startAs"]) => void;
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

// The same colours as the chips on a table card (TableStatusPills).
function getStatusClasses(status: ItemStatus): string {
  if (status === "pending") return "bg-status-idle-soft text-status-idle-ink";
  if (status === "preparing") return "bg-copper-100 text-copper-900";
  if (status === "ready") return "bg-status-ready-soft text-status-ready-ink";
  return "bg-status-idle-soft text-status-idle-ink";
}

// One dish in the order: its name and size, the line's price, and either the − and + buttons (not started yet, so it can
// still change) or where the kitchen is with it (it can no longer change, so there is nothing to press).
export default function OrderItemRow({ item, onQuantityChange, onDelete, onToGo, onStartAs }: OrderItemRowProps) {
  const [showConfirm, setShowConfirm] = useState(false);
  const isPendingItem = item.status === "pending";
  const size = item.size_name !== "Regular" ? item.size_name : null;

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
            <DialogTitle className="text-base font-semibold">Remove item?</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              Remove{" "}
              <span className="font-medium text-foreground">
                {item.item_name}
                {size ? ` (${size})` : ""}
              </span>{" "}
              from the order?
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 flex gap-3">
            <Button variant="outline" className="flex-1" onClick={() => setShowConfirm(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="flex-1"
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

      <div className="flex items-center gap-3 py-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{item.item_name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {size && <>{size} · </>}
            <span className="tabular-nums">{formatNu(item.unit_price * item.quantity)}</span>
          </p>
          {onToGo && isPendingItem && !item.startAs ? (
            // A switch on the row, so the dish can be packed for the guest to take away. It is a button that stays pressed.
            <button
              type="button"
              aria-pressed={item.to_go === true}
              onClick={() => onToGo(item.line_id, item.to_go !== true)}
              className={cn(
                "mr-2 mt-1.5 inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring coarse:h-9",
                item.to_go ? "border-copper-300 bg-copper-100 text-copper-900" : "border-border bg-transparent text-muted-foreground hover:bg-muted",
              )}
            >
              <ShoppingBag className="size-3" aria-hidden />
              Takeaway
            </button>
          ) : item.to_go ? (
            <span className="mr-2 mt-1.5 inline-flex items-center gap-1 rounded-full bg-copper-100 px-2 py-0.5 text-xs font-semibold text-copper-900">
              <ShoppingBag className="size-3" aria-hidden />
              Takeaway
            </span>
          ) : null}
          {onStartAs && isPendingItem && item.line_id.startsWith("new-") && (
            // The status the dish is added with, as a pill like the ones on dishes already sent; tap it to change.
            <span
              className={cn(
                "relative mt-1.5 inline-flex items-center rounded-full text-xs font-semibold focus-within:ring-2 focus-within:ring-ring",
                getStatusClasses(item.startAs ?? "pending"),
              )}
            >
              <span className="pointer-events-none absolute left-2">
                <StatusIcon status={item.startAs ?? "pending"} />
              </span>
              <select
                aria-label={`Status of ${item.item_name}`}
                value={item.startAs ?? "pending"}
                onChange={(e) => onStartAs(item.line_id, e.target.value === "pending" ? undefined : (e.target.value as CartItem["startAs"]))}
                className="h-7 cursor-pointer appearance-none rounded-full bg-transparent pl-6 pr-6 focus:outline-none coarse:h-9"
              >
                <option value="pending">Not started</option>
                <option value="preparing">Preparing</option>
                <option value="ready">Ready</option>
                <option value="served">Served</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2 h-3 w-3 opacity-70" aria-hidden />
            </span>
          )}
        </div>

        {isPendingItem ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="outline"
              size="icon"
              className="size-11 md:size-8 coarse:size-11"
              onClick={() => onQuantityChange(item.line_id, -1)}
              disabled={item.quantity <= 1}
              aria-label={`Decrease quantity of ${item.item_name}`}
            >
              <Minus className="size-4" />
            </Button>
            <span className="w-7 text-center text-sm font-semibold tabular-nums" aria-live="polite">
              {item.quantity}
            </span>
            <Button
              variant="outline"
              size="icon"
              className="size-11 md:size-8 coarse:size-11"
              onClick={() => onQuantityChange(item.line_id, 1)}
              aria-label={`Increase quantity of ${item.item_name}`}
            >
              <Plus className="size-4" />
            </Button>
            {/* Quiet until it is meant: grey, red only under the pointer. */}
            <Button
              variant="ghost"
              size="icon"
              className="ml-0.5 size-11 text-muted-foreground hover:bg-destructive/10 hover:text-destructive md:size-8 coarse:size-11"
              onClick={() => setShowConfirm(true)}
              aria-label={`Remove ${item.item_name}`}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-sm font-semibold tabular-nums">× {item.quantity}</span>
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold",
                getStatusClasses(item.status),
              )}
            >
              <StatusIcon status={item.status} />
              {getStatusLabel(item.status)}
            </span>
          </div>
        )}
      </div>
    </>
  );
}
