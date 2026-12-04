"use client";

import { useState } from "react";
import { Check, Download, Loader2 } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/shadcn-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { downloadAllQrCards } from "@/lib/utils/bulk-qr-download";
import { cn } from "@/lib/utils";
import { useRestoreFocus } from "./useRestoreFocus";

// Choose which tables' QR cards to download as one ZIP. Every table starts ticked, so "all of them" is one click and
// "just these few" is a few clicks.
type Tbl = { id: string; table_number: string };

export function DownloadQrDialog({
  tables,
  open,
  onOpenChange,
}: {
  tables: Tbl[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const restoreFocus = useRestoreFocus();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}
    >
      <DialogContent className="max-w-lg" {...restoreFocus}>
        {/* Mounted only while open, so every table starts ticked each time */}
        <Picker
          tables={tables}
          onClose={() => onOpenChange(false)}
          onBusy={setBusy}
        />
      </DialogContent>
    </Dialog>
  );
}

function Picker({
  tables,
  onClose,
  onBusy,
}: {
  tables: Tbl[];
  onClose: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(tables.map((t) => t.id)),
  );
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const busy = progress !== null;

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const chosen = tables.filter((t) => selected.has(t.id));
  const allSelected = chosen.length === tables.length;

  const download = async () => {
    if (busy || chosen.length === 0) return;
    setProgress({ done: 0, total: chosen.length });
    onBusy(true);
    try {
      const result = await downloadAllQrCards(chosen, (done, total) =>
        setProgress({ done, total }),
      );
      if (result.done === 0) {
        toast.error("Could not make the QR cards. Please try again.");
      } else {
        if (result.failed.length > 0) {
          toast.error(
            `Downloaded ${result.done} cards. Not made: ${result.failed.join(", ")}.`,
          );
        } else {
          toast.success(
            `${result.done} QR ${result.done === 1 ? "card" : "cards"} downloaded as qr-cards.zip`,
          );
        }
        onClose();
      }
    } catch (error) {
      console.error("Bulk QR download failed:", error);
      toast.error("Could not make the QR cards. Please try again.");
    } finally {
      setProgress(null);
      onBusy(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="text-base font-semibold">
          Download QR cards
        </DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          Choose the tables you need. The cards come together in one ZIP, ready
          to print.
        </DialogDescription>
      </DialogHeader>

      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground" aria-live="polite">
          {chosen.length} of {tables.length} selected
        </span>
        <button
          type="button"
          onClick={() =>
            setSelected(
              allSelected ? new Set() : new Set(tables.map((t) => t.id)),
            )
          }
          disabled={busy}
          className="min-h-9 rounded-md px-2 font-medium text-primary-ink underline-offset-4 hover:underline disabled:opacity-50"
        >
          {allSelected ? "Clear all" : "Select all"}
        </button>
      </div>

      <div className="max-h-[50vh] overflow-y-auto rounded-lg border p-3">
        <div
          role="group"
          aria-label="Tables"
          className="grid grid-cols-4 gap-2 sm:grid-cols-5"
        >
          {tables.map((table) => {
            const on = selected.has(table.id);
            return (
              <button
                key={table.id}
                type="button"
                role="checkbox"
                aria-checked={on}
                disabled={busy}
                onClick={() => toggle(table.id)}
                title={`Table ${table.table_number}`}
                className={cn(
                  "inline-flex min-h-10 w-full min-w-0 items-center justify-center gap-1.5 rounded-lg border px-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                  on
                    ? "border-primary/50 bg-primary/10 text-primary-ink hover:bg-primary/15"
                    : "border-border bg-background text-muted-foreground hover:bg-muted",
                )}
              >
                {on && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                <span className="truncate">{table.table_number}</span>
              </button>
            );
          })}
        </div>
      </div>

      <DialogFooter className="gap-2 sm:gap-2">
        <Button variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={download} disabled={busy || chosen.length === 0}>
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Download className="h-4 w-4" />
          )}
          {busy
            ? `Preparing ${progress.done} of ${progress.total}`
            : chosen.length === 0
              ? "Choose a table"
              : `Download ${chosen.length} ${chosen.length === 1 ? "card" : "cards"}`}
        </Button>
      </DialogFooter>
    </>
  );
}
