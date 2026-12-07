"use client";

// Pack food to take away from a table's bill: what could not be finished, or a dish to take for later. The packaging is
// chosen from the owner's packaging list (the same one a takeaway uses) and added to the table's bill, outside GST and the
// service charge. The staff may give it free. Saving replaces the whole choice, so it can also be changed or taken off.

import { useEffect, useState } from "react";
import { Loader2, Minus, Pencil, Plus } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/shadcn-button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCan } from "@/components/AuthProvider";
import { getTablePackaging, updateTablePackaging } from "@/lib/actions/takeaway/actions";
import { attempt } from "@/lib/client/stale-build";
import { cn } from "@/lib/utils";
import { formatNu } from "@/lib/utils/menu-price";
import PackagingListDialog from "./takeaway/PackagingListDialog";
import { usePackagingList, type PackagingLine, type PackagingOption } from "./takeaway/model";

interface PackLeftoversDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orderId: string;
  tableNumber?: string;
  /** The bill was changed: the table list is read again. */
  onSaved: () => void;
}

export default function PackLeftoversDialog({ open, onOpenChange, orderId, tableNumber, onSaved }: PackLeftoversDialogProps) {
  const list = usePackagingList(open);
  // The owner's list (each box, cup or bag and its price) is changed with menu:edit, here as in a new takeaway.
  const canEditList = useCan("menu:edit");
  const [editingList, setEditingList] = useState(false);
  // What the bill holds now (null while it is being read), and what is chosen on this screen.
  const [saved, setSaved] = useState<{ lines: PackagingLine[]; waived: boolean } | null>(null);
  const [lines, setLines] = useState<PackagingLine[]>([]);
  const [waived, setWaived] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let current = true;
    // The bill is read each time the dialog opens, so it never starts from a stale picture.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSaved(null);
    setLoadError(null);
    void (async () => {
      const read = await attempt(() => getTablePackaging(orderId));
      if (!current) return;
      if (!read.ok) {
        if (!read.stale) setLoadError("We could not reach the server. Close this and try again.");
        return;
      }
      if (!read.value.success) {
        setLoadError(read.value.error);
        return;
      }
      const have = read.value.packaging.lines.map((l) => ({ id: l.id, name: l.name, price: l.price, count: l.count }));
      setSaved({ lines: have, waived: read.value.packaging.waived });
      setLines(have);
      setWaived(read.value.packaging.waived);
    })();
    return () => {
      current = false;
    };
  }, [open, orderId]);

  const setPack = (option: PackagingOption, delta: number) =>
    setLines((prev) => {
      const line = prev.find((p) => p.id === option.id);
      const count = Math.max(0, (line?.count ?? 0) + delta);
      if (count === 0) return prev.filter((p) => p.id !== option.id);
      if (line) return prev.map((p) => (p.id === option.id ? { ...p, count } : p));
      return [...prev, { ...option, count }];
    });

  // The owner's list, plus anything already on the bill that has since left the list (so it can still be taken off).
  const choices: PackagingOption[] = [
    ...list.list.map((o) => lines.find((p) => p.id === o.id) ?? o),
    ...lines.filter((p) => !list.list.some((o) => o.id === p.id)),
  ];
  const countOf = (id: string) => lines.find((p) => p.id === id)?.count ?? 0;
  const has = lines.length > 0;
  const cents = lines.reduce((sum, p) => sum + Math.round(p.price * 100) * p.count, 0);
  const full = cents / 100;
  const charged = waived && has ? 0 : full;

  const same = (a: PackagingLine[], b: PackagingLine[]) =>
    a.length === b.length && a.every((x) => b.some((y) => y.id === x.id && y.count === x.count));
  const changed = saved !== null && (!same(lines, saved.lines) || (waived && has) !== (saved.waived && saved.lines.length > 0));

  const save = async () => {
    setBusy(true);
    const called = await attempt(() =>
      updateTablePackaging({
        order_id: orderId,
        packaging: lines.map((p) => ({ optionId: p.id, quantity: p.count })),
        packaging_waived: waived && has,
      }),
    );
    setBusy(false);
    if (!called.ok) {
      if (!called.stale) toast.error("We could not confirm that. Look at the bill before you try again.");
      return;
    }
    if (!called.value.success) {
      toast.error(called.value.error);
      return;
    }
    toast.success(has ? (waived ? "Packaging added to the bill, free." : "Packaging added to the bill.") : "Packaging taken off the bill.");
    onSaved();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-w-md rounded-xl p-6">
        <DialogHeader className="text-left">
          <DialogTitle className="text-lg font-semibold">Pack for takeaway{tableNumber ? ` · Table ${tableNumber}` : ""}</DialogTitle>
          <DialogDescription>
            For food the guests could not finish, or a dish to take for later. The packaging is added to this table&apos;s bill.
          </DialogDescription>
        </DialogHeader>

        {loadError ? (
          <p role="alert" className="rounded-lg border border-dashed px-3 py-4 text-center text-sm text-destructive">
            {loadError}
          </p>
        ) : saved === null || (!list.loaded && !list.failed) ? (
          <p className="flex items-center justify-center gap-2 rounded-lg border border-dashed px-3 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Loading…
          </p>
        ) : choices.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">
            {list.failed
              ? "The packaging list could not be loaded."
              : canEditList
                ? "No packaging is set up. Add your boxes and cups with Edit packaging."
                : "No packaging is set up. The owner adds boxes and cups."}
          </p>
        ) : (
          <>
            <ul className="divide-y">
              {choices.map((o) => {
                const n = countOf(o.id);
                return (
                  <li key={o.id} className="flex items-center justify-between gap-3 py-1.5">
                    <span className={cn("min-w-0 text-sm", n === 0 && "text-muted-foreground")}>
                      <span className={cn(n > 0 && "font-medium text-foreground")}>{o.name}</span> · {formatNu(o.price)}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <Button type="button" variant="outline" size="icon" className="size-11 md:size-8 coarse:size-11" disabled={n === 0 || busy} onClick={() => setPack(o, -1)} aria-label={`One fewer ${o.name}`}>
                        <Minus className="size-3.5" />
                      </Button>
                      <span className="w-6 text-center text-sm font-semibold tabular-nums" aria-live="polite">
                        {n}
                      </span>
                      <Button type="button" variant="outline" size="icon" className="size-11 md:size-8 coarse:size-11" disabled={busy} onClick={() => setPack(o, 1)} aria-label={`One more ${o.name}`}>
                        <Plus className="size-3.5" />
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
            {has && (
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm md:min-h-9 coarse:min-h-11">
                <input type="checkbox" checked={waived} disabled={busy} onChange={(e) => setWaived(e.target.checked)} className="size-4 accent-[var(--primary)]" />
                Give the packaging free
              </label>
            )}
            <div className="flex items-baseline justify-between gap-3 border-t pt-3 text-sm">
              <span className="text-muted-foreground">Packaging added to the bill</span>
              <span className="font-semibold tabular-nums">
                {waived && has && <span className="mr-2 font-normal text-muted-foreground line-through">{formatNu(full)}</span>}
                {formatNu(charged)}
              </span>
            </div>
          </>
        )}

        {canEditList && !loadError && saved !== null && (list.loaded || list.failed) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setEditingList(true)}
            className="-my-1 inline-flex min-h-11 items-center gap-1.5 self-start rounded-md px-1 text-sm font-medium text-primary-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 md:min-h-9 coarse:min-h-11"
          >
            <Pencil className="size-3.5" aria-hidden />
            Edit packaging
          </button>
        )}

        <div className="mt-2 flex gap-3">
          <Button variant="outline" className="flex-1" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button className="flex-1" disabled={busy || !changed || !!loadError} onClick={save}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </div>
      </DialogContent>
      <PackagingListDialog open={editingList} list={list.list} onClose={() => setEditingList(false)} onSaved={() => void list.reload()} />
    </Dialog>
  );
}
