"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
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
  const [selectedTableId, setSelectedTableId] = useState<string>("");
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    if (!open) return;
    setSelectedTableId(availableTables[0]?.id ?? "");
  }, [open, availableTables]);

  const selectedTable = useMemo(
    () => availableTables.find((t) => t.id === selectedTableId),
    [availableTables, selectedTableId],
  );

  const handleConfirm = () => {
    if (!selectedTableId) return;

    startTransition(async () => {
      const result = await switchOrderTable(orderId, selectedTableId);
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
            <label className="text-sm font-medium">Target table</label>
            <Select value={selectedTableId} onValueChange={setSelectedTableId}>
              <SelectTrigger>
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
            disabled={isPending || !selectedTableId || availableTables.length === 0}
          >
            {isPending ? "Switching..." : "Switch Table"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
