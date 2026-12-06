"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { createPackaging, deletePackaging, updatePackaging } from "@/lib/actions/takeaway/actions";
import { attempt } from "@/lib/client/stale-build";
import { newId, type PackagingOption } from "./model";

type Draft = { id: string; name: string; price: string };

// The owner's packaging list, set up once like the menu: each kind of box, cup or bag and what it costs. A takeaway
// picks from it; a change here does not alter takeaways already placed (they keep the price they had).
// Removing one only takes it off the list: takeaways that already used it keep it as it was.
export default function PackagingListDialog({
  open,
  list,
  onClose,
  onSaved,
}: {
  open: boolean;
  list: PackagingOption[];
  onClose: () => void;
  /** The list was changed on the server: the page reads it again. */
  onSaved: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      {/* Mounted only while open, so it starts from the saved list each time. */}
      {open && <Editor list={list} onClose={onClose} onSaved={onSaved} />}
    </Dialog>
  );
}

function Editor({ list, onClose, onSaved }: { list: PackagingOption[]; onClose: () => void; onSaved: () => void }) {
  const [rows, setRows] = useState<Draft[]>(() => list.map((p) => ({ id: p.id, name: p.name, price: String(p.price) })));
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const set = (id: string, change: Partial<Draft>) => setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...change } : r)));
  const priceOf = (r: Draft) => Number(r.price);
  const badName = (r: Draft) => r.name.trim() === "";
  const badPrice = (r: Draft) => r.price.trim() === "" || !Number.isFinite(priceOf(r)) || priceOf(r) < 0;

  // One call per change: removed entries, then changed ones, then new ones. The first refusal (for example a name already
  // used) stops the rest and is shown; what was saved before it stays saved, so the list is read again either way.
  const save = async () => {
    if (rows.some((r) => badName(r) || badPrice(r))) {
      setTried(true);
      return;
    }
    setSaving(true);
    setFailure(null);
    const clean = (r: Draft) => ({ name: r.name.trim(), price: Math.round(priceOf(r) * 100) / 100 });
    const kept = new Map(rows.map((r) => [r.id, r]));
    const calls: Array<() => Promise<{ success: boolean; error?: string }>> = [];
    for (const old of list) if (!kept.has(old.id)) calls.push(() => deletePackaging({ id: old.id }));
    for (const old of list) {
      const now = kept.get(old.id);
      if (now && (clean(now).name !== old.name || clean(now).price !== old.price)) calls.push(() => updatePackaging({ id: old.id, ...clean(now) }));
    }
    for (const r of rows) if (!list.some((o) => o.id === r.id)) calls.push(() => createPackaging(clean(r)));

    let error: string | null = null;
    for (const call of calls) {
      const done = await attempt(call);
      if (!done.ok) {
        error = done.stale ? "This screen is out of date. Reload it to continue." : "We could not reach the server. Look at the list before you try again.";
        break;
      }
      if (!done.value.success) {
        error = done.value.error ?? "That did not work.";
        break;
      }
    }
    setSaving(false);
    if (calls.length > 0) onSaved();
    if (error) setFailure(error);
    else onClose();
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
      {failure && (
        <p role="alert" className="-mt-2 text-xs text-destructive">
          {failure}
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
        <Button type="button" variant="outline" className="h-11 md:h-9 coarse:h-11" disabled={saving} onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" className="h-11 md:h-9 coarse:h-11" disabled={saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save list"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
