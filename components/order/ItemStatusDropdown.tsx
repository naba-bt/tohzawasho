"use client";

import { useEffect, useState, useTransition } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { updateItemStatus } from "@/lib/actions/order/actions";
import { ItemStatus, OrderRole } from "@/lib/types/order";
import { cn } from "@/lib/utils";
import toast from "react-hot-toast";

// ─── Style maps ──────────────────────────────────────────────────────────────

const STATUS_BADGE_STYLES: Record<ItemStatus, string> = {
  pending: "border-gray-300 bg-gray-50 text-gray-600",
  preparing: "border-amber-300 bg-amber-50 text-amber-700",
  ready: "border-blue-300 bg-blue-50 text-blue-700",
  served: "border-green-300 bg-green-50 text-green-700",
};

const STATUS_LABELS: Record<ItemStatus, string> = {
  pending: "Not started",
  preparing: "Preparing",
  ready: "Ready",
  served: "Served",
};

const DOT_STYLES: Record<ItemStatus, string> = {
  pending: "bg-gray-400",
  preparing: "bg-amber-500",
  ready: "bg-blue-500",
  served: "bg-green-500",
};

// ─── Owner dropdown styles ────────────────────────────────────────────────────

const TRIGGER_STYLES: Record<ItemStatus, string> = {
  pending: "border-gray-300 bg-gray-50 text-gray-600 hover:bg-gray-100",
  preparing: "border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100",
  ready: "border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100",
  served: "border-green-300 bg-green-50 text-green-700 hover:bg-green-100",
};

// ─── Kitchen / waiter action button styles ────────────────────────────────────

const NEXT_BTN_STYLES: Partial<Record<ItemStatus, string>> = {
  preparing: "border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100",
  ready: "border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100",
  served: "border-green-300 bg-green-50 text-green-700 hover:bg-green-100",
};

const NEXT_BTN_LABELS: Partial<Record<ItemStatus, string>> = {
  preparing: "Start Preparing",
  ready: "Mark Ready",
  served: "Mark Served",
};

const ALL_STATUSES: { value: ItemStatus; label: string }[] = [
  { value: "pending", label: "Not started" },
  { value: "preparing", label: "Preparing" },
  { value: "ready", label: "Ready" },
  { value: "served", label: "Served" },
];

// ─── Role-to-next-status logic ────────────────────────────────────────────────

/**
 * Returns the single next status the role can transition to from `current`,
 * or null if the role has no action available.
 */
function getNextStatus(
  role: OrderRole,
  current: ItemStatus,
): ItemStatus | null {
  if (role === "kitchen") {
    if (current === "pending") return "preparing";
    if (current === "preparing") return "ready";
    return null; // already ready or served — kitchen is done
  }
  if (role === "waiter") {
    if (current === "ready") return "served";
    return null; // only ready → served for waiters
  }
  return null; // owner uses the full dropdown below
}

// ─── Props ────────────────────────────────────────────────────────────────────

interface ItemStatusDropdownProps {
  orderId: string;
  lineId?: string;
  // A row that shows several identical lines as one (group-lines.ts): the change goes to every one of them.
  lineIds?: string[];
  menuItemId: string;
  sizeId: string;
  initialStatus: ItemStatus;
  role: OrderRole;
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function ItemStatusDropdown({
  orderId,
  lineId,
  lineIds,
  menuItemId,
  sizeId,
  initialStatus,
  role,
}: ItemStatusDropdownProps) {
  const [status, setStatus] = useState<ItemStatus>(initialStatus);
  const [isPending, startTransition] = useTransition();

  // Keep local UI state in sync with realtime updates from parent props.
  // Without this, expanded cards can show stale status until remounted.
  useEffect(() => {
    setStatus(initialStatus);
  }, [initialStatus]);

  const callUpdate = (newStatus: ItemStatus) => {
    if (newStatus === status) return;
    const prev = status;
    setStatus(newStatus); // optimistic

    startTransition(async () => {
      // One line at a time, so each is checked against the role rules on its own; the first refusal stops the rest.
      for (const id of lineIds && lineIds.length > 0 ? lineIds : [lineId]) {
        const result = await updateItemStatus({
          order_id: orderId,
          line_id: id,
          menu_item_id: menuItemId,
          size_id: sizeId,
          status: newStatus,
        });
        if (!result.success) {
          setStatus(prev); // revert; the next refresh shows which lines did move
          toast.error(result.error ?? "Failed to update status");
          return;
        }
      }
    });
  };

  // ── Owner: full dropdown ───────────────────────────────────────────────────
  if (role === "restaurant-owner") {
    return (
      <Select
        value={status}
        onValueChange={(v) => callUpdate(v as ItemStatus)}
        disabled={isPending}
      >
        <SelectTrigger
          className={cn(
            "h-7 w-[130px] text-xs font-medium px-2.5 gap-1.5 rounded-full border",
            TRIGGER_STYLES[status],
            isPending && "opacity-50 pointer-events-none",
          )}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="bg-white dark:bg-gray-950">
          {ALL_STATUSES.map((opt) => (
            <SelectItem key={opt.value} value={opt.value} className="text-xs">
              <span className="flex items-center gap-2">
                <span
                  className={cn("h-2 w-2 rounded-full", DOT_STYLES[opt.value])}
                />
                {opt.label}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  // ── Kitchen / Waiter: action button or read-only badge ────────────────────
  const nextStatus = getNextStatus(role, status);

  if (nextStatus) {
    // "Start Preparing" (kitchen, item is pending): add a pulse dot to
    // signal urgency — this item still needs attention from the kitchen.
    const isUrgent = role === "kitchen" && nextStatus === "preparing";

    return (
      <button
        onClick={() => callUpdate(nextStatus)}
        disabled={isPending}
        className={cn(
          "h-8 px-3 text-xs font-semibold rounded-full border transition-colors flex items-center gap-1.5",
          NEXT_BTN_STYLES[nextStatus],
          isPending && "opacity-50 pointer-events-none",
        )}
      >
        {isUrgent && (
          <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse shrink-0" />
        )}
        {isPending ? "…" : NEXT_BTN_LABELS[nextStatus]}
      </button>
    );
  }

  // Read-only badge — this role can no longer act on this item
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 h-7 px-2.5 text-xs font-medium rounded-full border",
        STATUS_BADGE_STYLES[status],
      )}
    >
      <span className={cn("h-2 w-2 rounded-full", DOT_STYLES[status])} />
      {STATUS_LABELS[status]}
    </span>
  );
}
