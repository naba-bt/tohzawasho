"use client";

import { X } from "lucide-react";
import toast from "react-hot-toast";
import { cn } from "@/lib/utils";
import { UNDO_MS } from "@/lib/utils/undo-window";

/**
 * The bar shown after a dish is served or moved: what happened, an Undo for UNDO_MS, and an X to put it away at once (a
 * run of changes would otherwise leave a stack of bars over the table's list). At the bottom: the top right holds the
 * page's buttons and the alerts bell. Tapping Undo closes the bar first, then runs `onUndo`.
 */
export function showUndoToast({ message, onUndo }: { message: string; onUndo: () => void | Promise<void> }) {
  toast.custom(
    (t) => (
      <div
        className={cn(
          "flex items-center gap-2 rounded-full bg-gray-900 py-1.5 pl-4 pr-1.5 text-sm text-white shadow-lg",
          t.visible ? "animate-in fade-in" : "opacity-0",
        )}
      >
        <span className="mr-1">{message}</span>
        <button
          type="button"
          onClick={() => {
            toast.dismiss(t.id);
            void onUndo();
          }}
          className="min-h-9 rounded-full bg-white px-4 py-1 font-semibold text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Undo
        </button>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={() => toast.dismiss(t.id)}
          className="flex size-9 shrink-0 items-center justify-center rounded-full text-white/70 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
    ),
    { duration: UNDO_MS, position: "bottom-center" },
  );
}
