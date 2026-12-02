"use client";

// Writing off a bill: the owner sees what is thrown away, the amount and the food already made, and must say why before
// the button works. The reason, the amount, the dishes and who did it are recorded and listed on Transactions.
// Two places use it: "Cancel and write off unpaid bill" on Requests (`reset`: every dish is cancelled and the table
// closed) and "Write off this bill" on Orders -> Tables (`bill`: the bill is closed unpaid and keeps its dishes).
// The screen only asks; the server checks the reason again and refuses if the bill is not the one that was shown.

import { useId, useState } from "react";
import { Button } from "@/components/ui/shadcn-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cleanWriteOffNote, foodAlreadyMade, foodSummary, money, WRITE_OFF_NOTE_MAX, type TabLines } from "@/lib/utils/write-off";

export default function WriteOffDialog({
  tableNumber,
  tab,
  mode = "reset",
  onCancel,
  onConfirm,
}: {
  tableNumber: string;
  tab: { total: number } & TabLines;
  mode?: "reset" | "bill";
  onCancel: () => void;
  onConfirm: (note: string) => void;
}) {
  const bill = mode === "bill";
  const [reason, setReason] = useState("");
  const titleId = useId();

  const note = cleanWriteOffNote(reason);
  const summary = foodSummary(tab);
  return (
    <Dialog open onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{bill ? `Write off Table ${tableNumber}'s bill?` : `Cancel Table ${tableNumber} and write off its bill?`}</DialogTitle>
          <DialogDescription className="sr-only">Write off the unpaid bill of Table {tableNumber}</DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
          {tab.total > 0 ? (
            <p className="text-base font-semibold">{money(tab.total)} will not be charged</p>
          ) : (
            <p className="font-semibold">There is nothing on this bill yet</p>
          )}
          {summary && <p className="mt-0.5">On the bill: {summary}.</p>}
          {foodAlreadyMade(tab) && (
            <p className="mt-1 font-semibold">
              {bill
                ? "Food has already been made for this table."
                : "Food has already been made for this table. The kitchen and the bar are told to stop."}
            </p>
          )}
        </div>

        <p className="text-sm text-muted-foreground">
          {bill && tab.total <= 0
            ? "Nothing is on this bill, so it is only closed: there is no loss to list on Transactions. Your reason is still kept."
            : bill
            ? "The bill is closed as not paid and listed on Transactions as written off. Dishes not served yet leave the kitchen and bar screens. This cannot be undone."
            : "Every dish is cancelled, the table is closed and its phones are signed out. This cannot be undone. To end the guests’ phone access and keep the bill, use Close instead."}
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
            {bill ? "Write off" : "Cancel and write off"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
