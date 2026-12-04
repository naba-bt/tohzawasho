"use client";

import { cn } from "@/lib/utils";
import {
  playItemReadySound,
  playNewOrderSound,
  playPaymentSound,
} from "@/lib/utils/notification-sound";
import { Bell, CheckCircle2, Info, X } from "lucide-react";
import { useEffect, useRef } from "react";

// ─── Types ────────────────────────────────────────────────────────────────────

export type NotificationVariant = "info" | "success" | "warning";
export type NotificationSound = "new-order" | "item-ready" | "payment";

export interface OrderNotification {
  id: string;
  message: string;
  variant: NotificationVariant;
  /** Which sound + vibration pattern to trigger when this notification first appears. */
  sound?: NotificationSound;
  /** The table_id this notification is tied to (used for per-table badge counts). */
  tableId?: string;
  /** The bill (the card on the Orders screen) the message is about; the history is kept per bill. */
  billId?: string;
}

// ─── Style maps ──────────────────────────────────────────────────────────────

const BANNER_STYLES: Record<NotificationVariant, string> = {
  info: "bg-blue-50 border-blue-200 text-blue-800",
  success: "bg-copper-50 border-copper-200 text-copper-900",
  warning: "bg-amber-50 border-amber-200 text-amber-800",
};

const ICON_MAP: Record<
  NotificationVariant,
  React.ComponentType<{ className?: string }>
> = {
  info: Bell,
  success: CheckCircle2,
  warning: Info,
};

// ─── Auto-dismiss delay ───────────────────────────────────────────────────────

const AUTO_DISMISS_MS = 8000;

// ─── Component ────────────────────────────────────────────────────────────────

interface OrderNotificationBannerProps {
  notifications: OrderNotification[];
  onDismiss: (id: string) => void;
}

export default function OrderNotificationBanner({
  notifications,
  onDismiss,
}: OrderNotificationBannerProps) {
  // Auto-dismiss timers keyed by notification id
  const timerRefs = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );
  // Track which notification ids have already had their sound played
  const soundedRefs = useRef<Set<string>>(new Set());

  useEffect(() => {
    notifications.forEach((n) => {
      // Auto-dismiss
      if (!timerRefs.current.has(n.id)) {
        const timer = setTimeout(() => {
          onDismiss(n.id);
          timerRefs.current.delete(n.id);
        }, AUTO_DISMISS_MS);
        timerRefs.current.set(n.id, timer);
      }

      // Sound + vibration — fire exactly once per notification
      if (n.sound && !soundedRefs.current.has(n.id)) {
        soundedRefs.current.add(n.id);
        if (n.sound === "new-order") playNewOrderSound();
        else if (n.sound === "item-ready") playItemReadySound();
        else if (n.sound === "payment") playPaymentSound();
      }
    });

    // If a notification was manually dismissed, clear its timer + sound ref
    const activeIds = new Set(notifications.map((n) => n.id));
    timerRefs.current.forEach((timer, id) => {
      if (!activeIds.has(id)) {
        clearTimeout(timer);
        timerRefs.current.delete(id);
      }
    });
    soundedRefs.current.forEach((id) => {
      if (!activeIds.has(id)) soundedRefs.current.delete(id);
    });
  }, [notifications, onDismiss]);

  // Clear all timers on unmount
  useEffect(() => {
    const timers = timerRefs.current;
    return () => {
      timers.forEach(clearTimeout);
    };
  }, []);

  if (notifications.length === 0) return null;

  return (
    <div className="space-y-2 mb-4" aria-live="polite">
      {notifications.map((n) => {
        const Icon = ICON_MAP[n.variant];
        return (
          <div
            key={n.id}
            className={cn(
              "flex items-center justify-between rounded-lg border px-4 py-2.5 text-sm font-medium shadow-sm",
              BANNER_STYLES[n.variant],
            )}
          >
            <span className="flex items-center gap-2">
              <Icon className="h-4 w-4 shrink-0" />
              {n.message}
            </span>
            <button
              onClick={() => onDismiss(n.id)}
              className="ml-4 shrink-0 opacity-60 hover:opacity-100 transition-opacity"
              aria-label="Dismiss"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
