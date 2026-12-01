"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/shadcn-button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { createTable, updateTable } from "@/lib/actions/table/actions";
import { useRestoreFocus } from "./useRestoreFocus";

// Adding a table and renaming one are the same single field, so they share one small dialog, like the others,
// instead of a card dropped into the list. With `table` it renames that table; without it, it adds one.
export function TableFormDialog({
  open,
  onOpenChange,
  table,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  table?: { id: string; table_number: string } | null;
  onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  // Radix keeps the content mounted while it fades out, and by then the parent has cleared `table`. Keep the table the
  // dialog was opened with so the wording does not flip from "Edit table T1" to "Add table" mid-fade.
  const [kept, setKept] = useState(table ?? null);
  if (open && (table ?? null) !== kept) setKept(table ?? null);
  const restoreFocus = useRestoreFocus();
  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="max-w-sm rounded-xl p-6" {...restoreFocus}>
        {/* Mounted only while the dialog is open, so the field starts fresh every time */}
        <TableForm table={kept} onClose={() => onOpenChange(false)} onSaved={onSaved} onBusy={setBusy} />
      </DialogContent>
    </Dialog>
  );
}

function TableForm({
  table,
  onClose,
  onSaved,
  onBusy,
}: {
  table: { id: string; table_number: string } | null;
  onClose: () => void;
  onSaved: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const editing = table !== null;
  const [tableNumber, setTableNumber] = useState(table?.table_number ?? "");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const name = tableNumber.trim();
    if (!name) {
      setError("Enter a table number or name");
      return;
    }
    if (editing && name === table.table_number) {
      onClose();
      return;
    }
    onBusy(true);
    startTransition(async () => {
      try {
        const result = editing
          ? await updateTable(table.id, { table_number: name })
          : await createTable({ table_number: name, is_active: true });
        if (result?.success) {
          toast.success(editing ? "Table updated" : "Table added");
          onClose();
          onSaved();
        } else {
          setError(result?.error || (editing ? "Failed to save table" : "Failed to add table"));
        }
      } catch (err) {
        console.error("Error saving table:", err);
        setError(editing ? "Failed to save table" : "Failed to add table");
      } finally {
        onBusy(false);
      }
    });
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <DialogHeader>
        <DialogTitle className="text-base font-semibold">{editing ? `Edit table ${table.table_number}` : "Add table"}</DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          {editing
            ? `You are renaming Table ${table.table_number}. Its QR keeps working; print the card again to show the new name.`
            : "Each table gets its own QR card for guests to scan."}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-1.5">
        <label htmlFor="table-number" className="text-sm font-medium">
          Table number
        </label>
        <Input
          id="table-number"
          autoFocus
          value={tableNumber}
          onChange={(event) => {
            setTableNumber(event.target.value);
            if (error) setError(null);
          }}
          placeholder="For example T1, 12 or Patio 3"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "table-number-error" : undefined}
          disabled={isPending}
          maxLength={40}
          className="h-11"
        />
        {error && (
          <p id="table-number-error" role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>

      <DialogFooter className="gap-2 sm:gap-2">
        <Button type="button" variant="outline" onClick={onClose} disabled={isPending}>
          Cancel
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {isPending ? "Saving..." : editing ? "Save" : "Add table"}
        </Button>
      </DialogFooter>
    </form>
  );
}
