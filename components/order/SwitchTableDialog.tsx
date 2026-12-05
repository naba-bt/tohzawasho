"use client";

import { useId, useMemo, useState, useTransition } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/shadcn-button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { switchOrderTable } from "@/lib/actions/order/actions";
import { attempt } from "@/lib/client/stale-build";
import toast from "react-hot-toast";

interface SwitchTableDialogProps {
  open: boolean;
  orderId: string;
  currentTableNumber: string;
  availableTables: Array<{ id: string; table_number: string; hasBill?: boolean }>;
  onOpenChange: (open: boolean) => void;
  onSwitched?: (orderId: string) => void;
}

export default function SwitchTableDialog({
  open,
  orderId,
  currentTableNumber,
  availableTables,
  onOpenChange,
  onSwitched,
}: SwitchTableDialogProps) {
  // Nothing is picked when the dialog opens: a table chosen for the waiter would move the order with a single tap.
  const [selectedTableId, setSelectedTableId] = useState<string>("");
  const [wasOpen, setWasOpen] = useState(open);
  const [isPending, startTransition] = useTransition();
  const pickerId = useId();
  const reasonId = useId();

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSelectedTableId("");
  }

  const selectedTable = useMemo(
    () => availableTables.find((t) => t.id === selectedTableId),
    [availableTables, selectedTableId],
  );

  // Why Switch table cannot be pressed, as text on the screen: a phone never shows a title or a tooltip. With no empty
  // table the box in the dialog already says so.
  const reason =
    availableTables.length > 0 && !selectedTable ? "Pick the table to move the order to." : null;

  const handleConfirm = () => {
    if (!selectedTable) return;
    const targetId = selectedTable.id;

    startTransition(async () => {
      // A dropped network or a deploy makes the call throw; attempt() keeps that from replacing the whole dashboard.
      const called = await attempt(() => switchOrderTable(orderId, targetId));
      if (!called.ok) {
        // An old build is told by the update banner; otherwise the server could not be reached and nothing was confirmed.
        if (!called.stale) toast.error("We could not confirm that. Look at the tables before you tap again.");
        return;
      }
      const result = called.value;
      if (!result.success) {
        toast.error(result.error ?? "Failed to switch table");
        return;
      }

      toast.success(
        `Order switched to Table ${selectedTable?.table_number ?? ""}`.trim(),
      );
      onOpenChange(false);
      onSwitched?.(orderId);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Switch table</DialogTitle>
          <DialogDescription>
            Move this active order from{" "}
            <span className="font-semibold text-foreground">
              Table {currentTableNumber}
            </span>{" "}
            to another table. A table that has a bill keeps it; this bill sits beside it.
          </DialogDescription>
        </DialogHeader>

        {availableTables.length === 0 ? (
          <div className="rounded-md border bg-muted/30 p-3 text-sm text-muted-foreground">
            There is no other table to move this bill to.
          </div>
        ) : (
          <div className="space-y-3">
            <label htmlFor={pickerId} className="text-sm font-medium">
              Target table
            </label>
            <Select value={selectedTableId} onValueChange={setSelectedTableId}>
              <SelectTrigger
                id={pickerId}
                className="h-11 focus-visible:ring-2 focus-visible:ring-ring md:h-9 coarse:h-11"
              >
                <SelectValue placeholder="Select a table" />
              </SelectTrigger>
              <SelectContent className="bg-white">
                {availableTables.map((table) => (
                  <SelectItem key={table.id} value={table.id}>
                    Table {table.table_number}
                    {table.hasBill ? " (has a bill)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {reason && (
              <p id={reasonId} className="text-sm text-muted-foreground">
                {reason}
              </p>
            )}
          </div>
        )}

        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isPending}
          >
            Cancel
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={isPending || !selectedTable}
            aria-describedby={reason ? reasonId : undefined}
          >
            {isPending ? "Switching..." : "Switch Table"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
