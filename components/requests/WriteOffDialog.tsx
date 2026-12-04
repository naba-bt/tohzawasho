"use client";

// "Write off this bill" on Orders -> Tables: the owner sees what is thrown away, the amount and the food already made,
// and must say why before the button works. The bill is closed unpaid and keeps its dishes; the reason, the amount, the
// dishes and who did it are recorded and listed on Transactions. (Requests' "Cancel order" never writes money off: it
// has its own dialog, CancelOrderDialog.) The screen only asks; the server checks the reason again and refuses if the
// bill is not the one that was shown.

import { useId, useState } from "react";
import { Button } from "@/components/ui/shadcn-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cleanWriteOffNote, foodAlreadyMade, foodSummary, money, WRITE_OFF_NOTE_MAX, type TabLines } from "@/lib/utils/write-off";

export default function WriteOffDialog({
  tableNumber,
  tab,
  onCancel,
  onConfirm,
}: {
  tableNumber: string;
  tab: { total: number } & TabLines;
  onCancel: () => void;
  onConfirm: (note: string) => void;
}) {
  const [reason, setReason] = useState("");
  const titleId = useId();

  const note = cleanWriteOffNote(reason);
  const summary = foodSummary(tab);
  return (
    <Dialog open onOpenChange={(next) => !next && onCancel()}>
      {/* Only Escape or Keep the bill close it: a tap that misses the box (easy on a phone) would lose the reason. */}
      <DialogContent className="max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{`Write off Table ${tableNumber}'s bill?`}</DialogTitle>
          <DialogDescription className="sr-only">Write off the unpaid bill of Table {tableNumber}</DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
          {tab.total > 0 ? (
            <p className="text-base font-semibold">{money(tab.total)} will not be charged</p>
          ) : (
            <p className="font-semibold">There is nothing on this bill yet</p>
          )}
          {summary && <p className="mt-0.5">On the bill: {summary}.</p>}
          {foodAlreadyMade(tab) && <p className="mt-1 font-semibold">Food has already been made for this table.</p>}
        </div>

        <p className="text-sm text-muted-foreground">
          {tab.total <= 0
            ? "Nothing is on this bill, so it is only closed: there is no loss to list on Transactions. Your reason is still kept."
            : "The bill is closed as not paid and listed on Transactions as written off. Dishes not served yet leave the kitchen and bar screens. This cannot be undone."}
        </p>

        <div>
          <label htmlFor={`${titleId}-why`} className="mb-1 block text-sm font-medium">
            Why are you writing this off?
          </label>
          <textarea
            id={`${titleId}-why`}
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={WRITE_OFF_NOTE_MAX}
            rows={2}
            placeholder="For example: guests left without paying"
            className="mb-1 w-full rounded-md border px-3 py-2 text-sm"
          />
          <p className="text-xs text-muted-foreground">Required. It is saved with your name and the amount.</p>
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={onCancel}>
            Keep the bill
          </Button>
          <Button variant="destructive" disabled={!note} onClick={() => note && onConfirm(note)}>
            Write off
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
