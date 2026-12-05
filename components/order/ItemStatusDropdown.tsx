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
import { attempt } from "@/lib/client/stale-build";
import { ItemStatus, OrderRole } from "@/lib/types/order";
import { cn } from "@/lib/utils";
import toast from "react-hot-toast";
import { Check } from "lucide-react";

// ─── Style maps ──────────────────────────────────────────────────────────────

// The same soft colours as the status chips on the table cards (TableStatusPills): grey not started, copper
// preparing, green ready. Served is done, so it is the quietest: no fill, a tick instead of a dot.
const STATUS_BADGE_STYLES: Record<ItemStatus, string> = {
  pending: "bg-status-idle-soft text-status-idle-ink",
  preparing: "bg-copper-100 text-copper-900",
  ready: "bg-status-ready-soft text-status-ready-ink",
  served: "bg-transparent text-muted-foreground",
};

const STATUS_LABELS: Record<ItemStatus, string> = {
  pending: "Not started",
  preparing: "Preparing",
  ready: "Ready",
  served: "Served",
};

const DOT_STYLES: Record<ItemStatus, string> = {
  pending: "bg-status-idle-dot",
  preparing: "bg-primary",
  ready: "bg-status-ready-dot",
  served: "bg-status-idle-dot",
};

// The dot before a status. On the pill Served gets a tick; in the list it opens it keeps a dot, since the list
// already ticks the status that is chosen.
function StatusMark({ status, tick = true }: { status: ItemStatus; tick?: boolean }) {
  return status === "served" && tick ? (
    <Check className="size-3.5 shrink-0" aria-hidden="true" />
  ) : (
    <span className={cn("size-2 shrink-0 rounded-full", DOT_STYLES[status])} aria-hidden="true" />
  );
}

// ─── Owner dropdown styles ────────────────────────────────────────────────────

const TRIGGER_STYLES: Record<ItemStatus, string> = {
  pending: "bg-status-idle-soft text-status-idle-ink hover:brightness-95",
  preparing: "bg-copper-100 text-copper-900 hover:bg-copper-200/70",
  ready: "bg-status-ready-soft text-status-ready-ink hover:brightness-95",
  served: "bg-transparent text-muted-foreground hover:bg-muted",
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
  // attempt() turns a thrown call (no network, or a page from before a deploy) into a refusal: thrown inside the
  // transition it would replace the whole dashboard with the error page and leave the optimistic status on the screen.
  const apply = async (target: ItemStatus): Promise<boolean> => {
    for (const id of lineIds && lineIds.length > 0 ? lineIds : [lineId]) {
      const called = await attempt(() =>
        updateItemStatus({
          order_id: orderId,
          line_id: id,
          menu_item_id: menuItemId,
          size_id: sizeId,
          status: target,
        }),
      );
      if (!called.ok) {
        // An old build is told by the update banner; otherwise the server could not be reached and nothing was confirmed.
        if (!called.stale) toast.error("We could not confirm that. Look at the dish before you tap again.");
        return false;
      }
      const result = called.value;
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
            type="button"
            onClick={() => {
              toast.dismiss(t.id);
              setStatus(previous);
              startTransition(async () => {
                if (!(await apply(previous))) setStatus(changedTo);
              });
            }}
            className="min-h-9 rounded-full bg-white px-4 py-1 font-semibold text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Undo
          </button>
        </div>
      ),
      // At the bottom, as an undo bar: the top right holds the page's buttons and the alerts bell.
      { duration: UNDO_MS, position: "bottom-center" },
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
            // A soft chip, not a bordered control: a status first, something to change second (the small chevron).
            "h-11 w-[8.5rem] shrink-0 gap-1.5 rounded-full border-0 px-3 text-[13px] font-medium shadow-none transition-[filter,background-color] focus:ring-2 focus:ring-ring focus:ring-offset-1 md:h-8 [&>svg:last-child]:size-3.5 [&>svg:last-child]:opacity-60 coarse:h-11",
            TRIGGER_STYLES[status],
            isPending && "opacity-50 pointer-events-none",
          )}
        >
          <SelectValue>
            <span className="flex items-center gap-1.5">
              <StatusMark status={status} />
              {STATUS_LABELS[status]}
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="bg-white dark:bg-gray-950">
          {ALL_STATUSES.map((s) => (
            <SelectItem key={s} value={s} className="min-h-11 text-sm">
              <span className="flex items-center gap-2">
                <StatusMark status={s} tick={false} />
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
        type="button"
        onClick={() => callUpdate(nextStatus)}
        disabled={isPending}
        aria-label={itemName ? `${NEXT_BTN_LABELS[nextStatus]}: ${itemName}` : undefined}
        className={cn(
          // Touch-sized on a phone, where a waiter taps it on the move; the compact 32px from md.
          "h-11 md:h-8 px-3 text-xs font-semibold rounded-full border transition-colors flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring coarse:h-11",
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
        "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium",
        STATUS_BADGE_STYLES[status],
      )}
    >
      <StatusMark status={status} />
      {STATUS_LABELS[status]}
    </span>
  );
}
