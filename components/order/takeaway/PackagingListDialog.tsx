"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { newId, savePackaging, type PackagingOption } from "./model";

type Draft = { id: string; name: string; price: string };

// The owner's packaging list, set up once like the menu: each kind of box, cup or bag and what it costs. A takeaway
// picks from it; a change here does not alter takeaways already placed (they keep the price they had).
// PROTOTYPE: saved in this browser only (model.ts) until the backend has a table for it.
export default function PackagingListDialog({
  open,
  list,
  onClose,
}: {
  open: boolean;
  list: PackagingOption[];
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      {/* Mounted only while open, so it starts from the saved list each time. */}
      {open && <Editor list={list} onClose={onClose} />}
    </Dialog>
  );
}

function Editor({ list, onClose }: { list: PackagingOption[]; onClose: () => void }) {
  const [rows, setRows] = useState<Draft[]>(() => list.map((p) => ({ id: p.id, name: p.name, price: String(p.price) })));
  const [tried, setTried] = useState(false);

  const set = (id: string, change: Partial<Draft>) => setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...change } : r)));
  const priceOf = (r: Draft) => Number(r.price);
  const badName = (r: Draft) => r.name.trim() === "";
  const badPrice = (r: Draft) => r.price.trim() === "" || !Number.isFinite(priceOf(r)) || priceOf(r) < 0;

  const save = () => {
    if (rows.some((r) => badName(r) || badPrice(r))) {
      setTried(true);
      return;
    }
    savePackaging(rows.map((r) => ({ id: r.id, name: r.name.trim(), price: Math.round(priceOf(r) * 100) / 100 })));
    onClose();
  };

  return (
    <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
      <DialogHeader className="text-left">
        <DialogTitle>Packaging list</DialogTitle>
        <DialogDescription>The boxes, cups and bags you charge for. Staff pick from these on a takeaway.</DialogDescription>
      </DialogHeader>

      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
          No packaging yet. Takeaways will have no packaging charge.
        </p>
      ) : (
        <ul className="space-y-2">
          <li aria-hidden="true" className="grid grid-cols-[minmax(0,1fr)_6.5rem_2.75rem] gap-2 text-xs font-medium text-muted-foreground md:grid-cols-[minmax(0,1fr)_6.5rem_2.25rem]">
            <span>Name</span>
            <span>Price (Nu.)</span>
          </li>
          {rows.map((r, i) => (
            <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_6.5rem_2.75rem] items-start gap-2 md:grid-cols-[minmax(0,1fr)_6.5rem_2.25rem]">
              <Input
                value={r.name}
                onChange={(e) => set(r.id, { name: e.target.value })}
                placeholder="e.g. Soup cup"
                aria-label={`Packaging ${i + 1} name`}
                aria-invalid={tried && badName(r)}
                autoFocus={i === rows.length - 1 && r.name === ""}
                className="h-11 md:h-9 coarse:h-11"
              />
              <Input
                value={r.price}
                onChange={(e) => set(r.id, { price: e.target.value })}
                inputMode="decimal"
                aria-label={`${r.name || `Packaging ${i + 1}`} price in Nu.`}
                aria-invalid={tried && badPrice(r)}
                className="h-11 tabular-nums md:h-9 coarse:h-11"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 text-muted-foreground hover:text-destructive md:size-9 coarse:size-11"
                onClick={() => setRows((prev) => prev.filter((x) => x.id !== r.id))}
                aria-label={`Remove ${r.name || `packaging ${i + 1}`}`}
              >
                <Trash2 className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {tried && rows.some((r) => badName(r) || badPrice(r)) && (
        <p role="alert" className="-mt-2 text-xs text-destructive">
          Each one needs a name and a price (0 or more).
        </p>
      )}

      <Button
        type="button"
        variant="outline"
        className="h-11 w-fit gap-1.5 md:h-9 coarse:h-11"
        onClick={() => setRows((prev) => [...prev, { id: newId("pack"), name: "", price: "" }])}
      >
        <Plus className="size-4" aria-hidden="true" />
        Add packaging
      </Button>

      <DialogFooter className="gap-2 sm:gap-0">
        <Button type="button" variant="outline" className="h-11 md:h-9 coarse:h-11" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" className="h-11 md:h-9 coarse:h-11" onClick={save}>
          Save list
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
