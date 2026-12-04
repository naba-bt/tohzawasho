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
  preparing: "border-copper-200 bg-copper-50 text-primary-ink",
  ready: "border-copper-900 bg-copper-900 text-white",
  served: "border-copper-200 bg-copper-50 text-primary-ink",
};

const STATUS_LABELS: Record<ItemStatus, string> = {
  pending: "Not started",
  preparing: "Preparing",
  ready: "Ready",
  served: "Served",
};

const DOT_STYLES: Record<ItemStatus, string> = {
  pending: "bg-gray-400",
  preparing: "bg-primary",
  ready: "bg-copper-900",
  served: "bg-gray-400",
};

// ─── Owner dropdown styles ────────────────────────────────────────────────────

const TRIGGER_STYLES: Record<ItemStatus, string> = {
  pending: "border-gray-300 bg-gray-50 text-gray-700 hover:bg-gray-100",
  preparing: "border-copper-200 bg-copper-50 text-primary-ink hover:bg-copper-100",
  ready: "border-copper-900 bg-copper-900 text-white hover:bg-copper-950",
  served: "border-gray-200 bg-gray-50 text-gray-500 hover:bg-gray-100",
};

// ─── Kitchen / waiter action button styles ────────────────────────────────────

const NEXT_BTN_STYLES: Partial<Record<ItemStatus, string>> = {
  preparing: "border-primary bg-primary text-text hover:bg-copper-600",
  ready: "border-copper-900 bg-copper-900 text-white hover:bg-copper-950",
  served: "border-copper-200 bg-copper-50 text-primary-ink hover:bg-copper-100",
};

const NEXT_BTN_LABELS: Partial<Record<ItemStatus, string>> = {
  preparing: "Start Preparing",
  ready: "Mark Ready",
  served: "Mark Served",
};

const ALL_STATUSES: ItemStatus[] = ["pending", "preparing", "ready", "served"];

// How long the Undo stays on the screen after the owner changes a status.
const UNDO_MS = 10_000;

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
  return null; // the owner picks any status from the dropdown below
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
  // "2 × Pork Momo": names the dish in the owner's Undo message
  label?: string;
  // The dish name, for the screen-reader name of the status control
  itemName?: string;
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
  label,
  itemName,
}: ItemStatusDropdownProps) {
  const [status, setStatus] = useState<ItemStatus>(initialStatus);
  const [isPending, startTransition] = useTransition();

  // Keep local UI state in sync with realtime updates from parent props.
  // Without this, expanded cards can show stale status until remounted.
  useEffect(() => {
    setStatus(initialStatus);
  }, [initialStatus]);

  // One line at a time, so each is checked against the role rules on its own; the first refusal stops the rest.
  const apply = async (target: ItemStatus): Promise<boolean> => {
    for (const id of lineIds && lineIds.length > 0 ? lineIds : [lineId]) {
      const result = await updateItemStatus({
        order_id: orderId,
        line_id: id,
        menu_item_id: menuItemId,
        size_id: sizeId,
        status: target,
      });
      if (!result.success) {
        toast.error(result.error ?? "Failed to update status");
        return false;
      }
    }
    return true;
  };

  // The owner's Undo: put the dish back where it was, for 10 seconds after a change.
  const offerUndo = (changedTo: ItemStatus, previous: ItemStatus) => {
    toast.custom(
      (t) => (
        <div
          className={cn(
            "flex items-center gap-3 rounded-full bg-gray-900 py-2 pl-4 pr-2 text-sm text-white shadow-lg",
            t.visible ? "animate-in fade-in" : "opacity-0",
          )}
        >
          <span>{label ? `${label}: ${STATUS_LABELS[changedTo]}` : STATUS_LABELS[changedTo]}</span>
          <button
            onClick={() => {
              toast.dismiss(t.id);
              setStatus(previous);
              startTransition(async () => {
                if (!(await apply(previous))) setStatus(changedTo);
              });
            }}
            className="rounded-full bg-white px-4 py-1 font-semibold text-gray-900"
          >
            Undo
          </button>
        </div>
      ),
      { duration: UNDO_MS },
    );
  };

  const callUpdate = (newStatus: ItemStatus) => {
    if (newStatus === status) return;
    const prev = status;
    setStatus(newStatus); // optimistic

    startTransition(async () => {
      if (!(await apply(newStatus))) {
        setStatus(prev); // revert; the next refresh shows which lines did move
        return;
      }
      if (role === "restaurant-owner") offerUndo(newStatus, prev);
    });
  };

  // ── Owner: pick any of the four statuses ───────────────────────────────────
  if (role === "restaurant-owner") {
    return (
      <Select
        value={status}
        onValueChange={(v) => callUpdate(v as ItemStatus)}
        disabled={isPending}
      >
        <SelectTrigger
          aria-label={`Status for ${itemName ?? "item"}, currently ${STATUS_LABELS[status]}`}
          className={cn(
            "h-11 w-[148px] shrink-0 gap-2 rounded-full border px-3.5 text-sm font-semibold md:h-9",
            TRIGGER_STYLES[status],
            isPending && "opacity-50 pointer-events-none",
          )}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="bg-white dark:bg-gray-950">
          {ALL_STATUSES.map((s) => (
            <SelectItem key={s} value={s} className="min-h-11 text-sm">
              <span className="flex items-center gap-2.5">
                <span className={cn("h-2.5 w-2.5 rounded-full", DOT_STYLES[s])} />
                {STATUS_LABELS[s]}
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
        aria-label={itemName ? `${NEXT_BTN_LABELS[nextStatus]}: ${itemName}` : undefined}
        className={cn(
          "h-8 px-3 text-xs font-semibold rounded-full border transition-colors flex items-center gap-1.5",
          NEXT_BTN_STYLES[nextStatus],
          isPending && "opacity-50 pointer-events-none",
        )}
      >
        {isUrgent && (
          <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse shrink-0" />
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
