"use client";

import { Button } from "@/components/ui/shadcn-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  /** For a notice with nothing to confirm: only the close button is shown. */
  hideConfirm?: boolean;
  isPending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

// A yes/no question on the shared Radix dialog: Escape and the Cancel button close it, focus stays
// inside while it is open, and it is announced as a dialog. It cannot be dismissed while pending.
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
  hideConfirm = false,
  isPending = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && !isPending && onCancel()}
    >
      <DialogContent hideClose className="max-w-sm gap-5 rounded-xl p-6">
        <DialogHeader className="space-y-2 text-left">
          <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
          {description ? (
            <DialogDescription>{description}</DialogDescription>
          ) : (
            <DialogDescription className="sr-only">{title}</DialogDescription>
          )}
        </DialogHeader>
        <DialogFooter className="flex-row gap-3 sm:space-x-0">
          <Button
            variant="outline"
            className="flex-1"
            onClick={onCancel}
            disabled={isPending}
          >
            {cancelLabel}
          </Button>
          {!hideConfirm && (
            <Button
              variant={destructive ? "destructive" : "default"}
              className="flex-1"
              onClick={onConfirm}
              disabled={isPending}
            >
              {isPending ? "Please wait..." : confirmLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
