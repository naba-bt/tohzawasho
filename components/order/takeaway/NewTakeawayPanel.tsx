"use client";

import { useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft, Minus, Pencil, Plus, ShoppingBag } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/shadcn-button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { BellSlot } from "@/components/owner-nav/pinned-bell";
import { Input } from "@/components/ui/input";
import MenuPicker from "@/components/order/MenuPicker";
import OrderItemRow, { type CartItem } from "@/components/order/OrderItemRow";
import SizePickerModal from "@/components/order/SizePickerModal";
import { BANK_OPTIONS, type BankName, type MenuSearchResult } from "@/lib/types/order";
import { createTakeaway, getOrder, updateOrder } from "@/lib/actions/order/actions";
import { updateTakeaway } from "@/lib/actions/takeaway/actions";
import { attempt } from "@/lib/client/stale-build";
import { countByDish, mergeEdit } from "@/lib/utils/order-edit";
import { cn } from "@/lib/utils";
import { formatNu } from "@/lib/utils/menu-price";
import PackagingListDialog from "./PackagingListDialog";
import {
  newId,
  takeawayBill,
  usePackagingList,
  type ActionResult,
  type PackagingLine,
  type PackagingOption,
  type Rates,
  type Takeaway,
  type useTakeaways,
} from "./model";

// A new takeaway: who it is for and how to reach them, whether it is collected or delivered (and where to), the
// dishes, any packaging from the owner's list, and whether it is paid now or later.
//
// Name, phone and (for a delivery) the place are required, but they can be filled in at any point: staff often get
// the order first and the name last. Nothing complains until "Place", which then points at each one still missing.
//
// With `existing` the same page changes a takeaway already placed (the customer rang to add a drink): it opens filled
// in, dishes the kitchen has not started can still change, started ones stay as they are (as at a table), and the
// payment is left to the takeaway's own pop-up. A takeaway that is already paid cannot be changed (the server refuses),
// so the pop-up does not offer this page for it.

type Field = "name" | "phone" | "location";
const FIELD_ID: Record<Field, string> = { name: "takeaway-name", phone: "takeaway-phone", location: "takeaway-location" };

type Who = {
  name: string;
  phone: string;
  handover: Takeaway["handover"];
  location: string | null;
  packaging_waived: boolean;
  packaging: Array<{ optionId: string; quantity: number }>;
};

const digits = (s: string) => s.replace(/\D/g, "").length;

function problems(name: string, phone: string, handover: Takeaway["handover"], location: string): Partial<Record<Field, string>> {
  const out: Partial<Record<Field, string>> = {};
  if (!name.trim()) out.name = "Add the customer's name.";
  if (!phone.trim()) out.phone = "Add a number to call.";
  else if (digits(phone) < 5) out.phone = "That number looks too short.";
  if (handover === "delivery" && !location.trim()) out.location = "Add where it should go.";
  return out;
}

function Segmented<T extends string | boolean>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { v: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-0.5 rounded-lg border bg-muted/50 p-0.5">
      {options.map(({ v, label: text }) => (
        <button
          key={text}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={cn(
            "h-11 flex-1 rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9 coarse:h-11",
            value === v ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function Block({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="border-b py-4 last:border-b-0">
      <div className="mb-3 flex min-h-6 items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">{title}</h3>
        {aside}
      </div>
      {children}
    </div>
  );
}

export default function NewTakeawayPanel({
  existing,
  canEditMenu,
  rates: newRates,
  actions,
  onBack,
  onPlaced,
}: {
  existing?: Takeaway;
  canEditMenu: boolean;
  /** The restaurant's rates, for a takeaway placed now (one already placed keeps its own). */
  rates: Rates;
  actions: ReturnType<typeof useTakeaways>;
  onBack: () => void;
  /** It was saved: the page reads the list again and shows it. */
  onPlaced: () => void;
}) {
  const packagingChoices = usePackagingList(true);
  const packagingList = packagingChoices.list;
  const rates: Rates = existing ? { gst: existing.gstRate, service: existing.serviceRate } : newRates;
  const [saving, setSaving] = useState(false);
  // One id for one attempt to place it: pressing the button again after a lost answer never places a second order.
  const requestIdRef = useRef<string | null>(null);
  // What that id was used for: after a lost answer the id is kept for a retry of the same order, but a changed order gets a new one.
  const requestContentRef = useRef<string>("");
  const [journal, setJournal] = useState("");
  const [name, setName] = useState(existing?.name ?? "");
  const [phone, setPhone] = useState(existing?.phone ?? "");
  const [handover, setHandover] = useState<Takeaway["handover"]>(existing?.handover ?? "pickup");
  const [location, setLocation] = useState(existing?.location ?? "");
  const [note, setNote] = useState(existing?.note ?? "");
  const [noteOpen, setNoteOpen] = useState(!!existing?.note);
  const [cart, setCart] = useState<CartItem[]>(() => (existing?.items ?? []).map((i) => ({ ...i, line_id: i.line_id ?? newId("line") }) as CartItem));
  const [packaging, setPackaging] = useState<PackagingLine[]>(existing?.packaging ?? []);
  const [waived, setWaived] = useState(existing?.packagingWaived ?? false);
  const [payNow, setPayNow] = useState(false);
  const [method, setMethod] = useState<BankName>("Cash");
  const [sizeItem, setSizeItem] = useState<MenuSearchResult | null>(null);
  // Set by the first "Place": from then on each missing field says so, and stops saying so once it is filled.
  const [tried, setTried] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [editingList, setEditingList] = useState(false);

  const snapshot = (v: { name: string; phone: string; handover: string; location: string; note: string; cart: { line_id?: string; quantity: number }[]; packaging: PackagingLine[]; waived: boolean }) =>
    JSON.stringify([v.name, v.phone, v.handover, v.location, v.note, v.cart.map((c) => [c.line_id, c.quantity]), v.packaging.map((p) => [p.id, p.count]), v.waived]);
  // What it was when the page opened, to tell whether anything changed.
  const [startSignature] = useState(() =>
    snapshot({
      name: existing?.name ?? "",
      phone: existing?.phone ?? "",
      handover: existing?.handover ?? "pickup",
      location: existing?.location ?? "",
      note: existing?.note ?? "",
      cart: existing?.items ?? [],
      packaging: existing?.packaging ?? [],
      waived: existing?.packagingWaived ?? false,
    }),
  );

  const quantities = useMemo(() => {
    const by: Record<string, number> = {};
    for (const c of cart) by[c.menu_item_id] = (by[c.menu_item_id] ?? 0) + c.quantity;
    return by;
  }, [cart]);

  const addToCart = (item: MenuSearchResult, sizeId: string, sizeName: string, price: number) => {
    setCart((prev) => {
      // Only a dish not started yet takes one more; a started one gets a new line beside it.
      const same = prev.find((c) => c.menu_item_id === item.id && c.size_id === sizeId && c.status === "pending");
      if (same) return prev.map((c) => (c === same ? { ...c, quantity: c.quantity + 1 } : c));
      return [
        ...prev,
        { line_id: newId("new"), menu_item_id: item.id, size_id: sizeId, item_name: item.name, size_name: sizeName, unit_price: price, quantity: 1, status: "pending" },
      ];
    });
  };

  const pick = (item: MenuSearchResult) => {
    if (item.has_multiple_sizes && item.sizes.length > 1) setSizeItem(item);
    else if (item.sizes[0]) addToCart(item, item.sizes[0].id, item.sizes[0].size_name, item.sizes[0].price);
  };

  const change = (lineId: string, delta: number) =>
    setCart((prev) => prev.map((c) => (c.line_id === lineId ? { ...c, quantity: c.quantity + delta } : c)).filter((c) => c.quantity > 0));

  // One more or one fewer of a kind of packaging. The line keeps the name and price it had when first chosen.
  const setPack = (option: PackagingOption, delta: number) =>
    setPackaging((prev) => {
      const line = prev.find((p) => p.id === option.id);
      const count = Math.max(0, (line?.count ?? 0) + delta);
      if (count === 0) return prev.filter((p) => p.id !== option.id);
      if (line) return prev.map((p) => (p.id === option.id ? { ...p, count } : p));
      return [...prev, { ...option, count }];
    });

  // The owner's list, plus anything on this takeaway that has since left the list (so it can still be taken off).
  const packChoices: PackagingOption[] = [
    ...packagingList.map((o) => packaging.find((p) => p.id === o.id) ?? o),
    ...packaging.filter((p) => !packagingList.some((o) => o.id === p.id)),
  ];
  const countOf = (id: string) => packaging.find((p) => p.id === id)?.count ?? 0;
  const hasPackaging = packaging.length > 0;

  const items = cart.map((c) => ({ ...c, subtotal: c.unit_price * c.quantity }));
  const bill = takeawayBill({ items, packaging, packagingWaived: waived && packaging.length > 0 }, rates);
  const dishCount = cart.reduce((n, c) => n + c.quantity, 0);
  const editable = cart.filter((c) => !existing || c.status === "pending");
  const locked = existing ? cart.filter((c) => c.status !== "pending") : [];

  const errors = tried ? problems(name, phone, handover, location) : {};
  const missing = (Object.keys(errors) as Field[]).length;

  // Leaving with something filled in asks first, as a table's new order does: Back is easy to tap by mistake.
  const signature = snapshot({ name, phone, handover, location, note, cart, packaging, waived });
  const hasEntries = existing
    ? signature !== startSignature
    : cart.length > 0 || packaging.length > 0 || [name, phone, location, note].some((s) => s.trim() !== "");
  const handleBack = () => {
    if (hasEntries) setConfirmDiscard(true);
    else onBack();
  };

  const place = async () => {
    const found = problems(name, phone, handover, location);
    const first = (["name", "phone", "location"] as Field[]).find((f) => found[f]);
    if (first) {
      // The messages are on the page before the field takes focus, so a screen reader reads the first with its field.
      flushSync(() => setTried(true));
      document.getElementById(FIELD_ID[first])?.focus();
      return;
    }
    if (cart.length === 0) {
      toast.error("Please add at least one dish", { position: "bottom-center" });
      return;
    }
    if (!existing && payNow && method !== "Cash" && !journal.trim()) {
      toast.error("Add the journal number of the transfer", { position: "bottom-center" });
      document.getElementById("takeaway-journal")?.focus();
      return;
    }
    const who: Who = {
      name: name.trim(),
      phone: phone.trim(),
      handover,
      location: handover === "delivery" ? location.trim() : null,
      packaging_waived: hasPackaging && waived,
      packaging: packaging.map((p) => ({ optionId: p.id, quantity: p.count })),
    };
    setSaving(true);
    try {
      if (existing) await saveChanges(who);
      else await placeNew(who);
    } finally {
      setSaving(false);
    }
  };

  const unreachable = (e: { stale: boolean }) => {
    if (!e.stale) toast.error("We could not confirm that. Look at the takeaway before you try again.", { position: "bottom-center" });
  };

  const placeNew = async (who: Who) => {
    const dishes = [...countByDish(cart)].map(([key, quantity]) => {
      const [menu_item_id, size_id] = key.split("::");
      return { menu_item_id, size_id, quantity };
    });
    const content = JSON.stringify([who, dishes, note.trim()]);
    if (content !== requestContentRef.current) requestIdRef.current = null;
    requestContentRef.current = content;
    requestIdRef.current ??= crypto.randomUUID();
    const placed = await attempt(() => createTakeaway({ ...who, items: dishes, special_note: note.trim() || null, client_request_id: requestIdRef.current! }));
    if (!placed.ok) return unreachable(placed);
    if (!placed.value.success || !placed.value.order) {
      toast.error(placed.value.error ?? "Failed to place the takeaway", { position: "bottom-center" });
      return;
    }
    requestIdRef.current = null;
    if (payNow) {
      const paid: ActionResult = await actions.pay({ id: placed.value.order.id, phone: who.phone }, { method, journal, requestId: crypto.randomUUID() });
      if (paid.ok) toast.success(`Takeaway for ${who.name} placed and paid`, { position: "bottom-center" });
      else toast.error(`Placed for ${who.name}, but the payment was not taken: ${paid.error} Open it to try again.`, { position: "bottom-center", duration: 7000 });
    } else {
      toast.success(`Takeaway for ${who.name} placed`, { position: "bottom-center" });
    }
    onPlaced();
  };

  // The dishes first (on top of the order as it is now, so a dish someone else added meanwhile is kept), then who it is
  // for and the packaging. If the second part is refused the dishes are already saved, and the message says so.
  const saveChanges = async (who: Who) => {
    if (!existing) return;
    const mine = countByDish(cart);
    const same = (a: unknown[], b: unknown[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    const changedDishes = !same([...mine], [...countByDish(existing.items)]) || note.trim() !== (existing.note ?? "");
    if (changedDishes) {
      const read = await attempt(() => getOrder(existing.id));
      if (!read.ok) return unreachable(read);
      if (!read.value.success || !read.value.order) {
        toast.error(read.value.error ?? "We could not read this order. Try again.", { position: "bottom-center" });
        return;
      }
      const merged = mergeEdit(countByDish(existing.items), mine, countByDish(read.value.order.items));
      const saved = await attempt(() => updateOrder(existing.id, { items: merged.items, special_note: note.trim() }));
      if (!saved.ok) return unreachable(saved);
      if (!saved.value.success) {
        toast.error(saved.value.error ?? "Failed to update the takeaway", { position: "bottom-center" });
        return;
      }
    }
    const detailsChanged =
      who.name !== existing.name ||
      who.phone !== existing.phone ||
      who.handover !== existing.handover ||
      (who.location ?? "") !== (existing.location ?? "") ||
      who.packaging_waived !== existing.packagingWaived ||
      !same(who.packaging.map((p) => [p.optionId, p.quantity]), existing.packaging.map((p) => [p.id, p.count]));
    if (detailsChanged) {
      const saved = await attempt(() => updateTakeaway({ order_id: existing.id, ...who }));
      if (!saved.ok) return unreachable(saved);
      if (!saved.value.success) {
        toast.error(`${changedDishes ? "The dishes are saved, but " : ""}${saved.value.error}`, { position: "bottom-center", duration: 7000 });
        if (changedDishes) onPlaced();
        return;
      }
    }
    toast.success(`Takeaway for ${who.name} updated`, { position: "bottom-center" });
    onPlaced();
  };

  const field = (f: Field) => ({
    id: FIELD_ID[f],
    "aria-invalid": !!errors[f],
    "aria-describedby": errors[f] ? `${FIELD_ID[f]}-error` : undefined,
  });
  const fieldError = (f: Field) =>
    errors[f] && (
      <p id={`${FIELD_ID[f]}-error`} className="mt-1 text-xs text-destructive">
        {errors[f]}
      </p>
    );

  const buttonLabel = existing
    ? hasEntries
      ? "Save changes"
      : "No changes yet"
    : payNow
      ? `Place order and take ${formatNu(bill.total)}`
      : "Place takeaway order";

  return (
    <div className="flex flex-col pb-28 lg:pb-0">
      {/* The page's one heading while it is open, Back beside it where the eye starts, and the alerts bell at its end
          (BellSlot), so the bell scrolls with the heading instead of floating over the order column. */}
      <header className="mb-5 flex items-start gap-2">
        <Button type="button" variant="ghost" size="icon" className="-ml-2 mt-0.5 size-11 shrink-0 md:size-9 coarse:size-11" onClick={handleBack} aria-label="Back to orders">
          <ArrowLeft className="size-5" />
        </Button>
        <div className="min-w-0">
          <h1 className="truncate font-heading text-2xl font-semibold tracking-tight">{existing ? `Takeaway · ${existing.name}` : "New takeaway"}</h1>
          <p className="text-sm text-muted-foreground">
            {existing ? "Add dishes, or change the ones not started yet" : "Tap a dish to add it · the customer's details can come last"}
          </p>
        </div>
        <div className="ml-auto shrink-0">
          <BellSlot />
        </div>
      </header>

      {/* The menu takes the width; the order sits at the right and stays in view while the menu scrolls, at most a
          screen tall, with its own scroll and the total and button pinned at its foot (as a table's order). */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start xl:grid-cols-[minmax(0,1fr)_25rem]">
        <div className="min-w-0">
          <MenuPicker onPick={pick} quantities={quantities} canEditMenu={canEditMenu} />
        </div>

        <section aria-label="This takeaway" className="flex min-w-0 flex-col rounded-xl border bg-card lg:sticky lg:top-4 lg:max-h-[calc(100dvh-7rem)]">
          <div className="min-h-0 flex-1 overflow-y-auto px-4">
            <Block title="Customer">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                <div>
                  <label htmlFor={FIELD_ID.name} className="mb-1.5 block text-sm font-medium">
                    Name
                  </label>
                  <Input {...field("name")} value={name} onChange={(e) => setName(e.target.value)} placeholder="Who is it for?" autoComplete="off" className="h-11 md:h-9 coarse:h-11" />
                  {fieldError("name")}
                </div>
                <div>
                  <label htmlFor={FIELD_ID.phone} className="mb-1.5 block text-sm font-medium">
                    Phone
                  </label>
                  <Input {...field("phone")} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="17 12 34 56" inputMode="tel" autoComplete="off" className="h-11 md:h-9 coarse:h-11" />
                  {fieldError("phone")}
                </div>
              </div>
              <div className="mt-3">
                <Segmented
                  label="Collected or delivered"
                  value={handover}
                  onChange={setHandover}
                  options={[
                    { v: "pickup", label: "Pick up" },
                    { v: "delivery", label: "Delivery" },
                  ]}
                />
              </div>
              {handover === "delivery" && (
                <div className="mt-3">
                  <label htmlFor={FIELD_ID.location} className="mb-1.5 block text-sm font-medium">
                    Deliver to
                  </label>
                  <Input
                    {...field("location")}
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="Area and a landmark, e.g. Changzamtog, near the school"
                    autoComplete="off"
                    className="h-11 md:h-9 coarse:h-11"
                  />
                  {fieldError("location")}
                </div>
              )}
            </Block>

            <Block
              title="Dishes"
              aside={dishCount > 0 && <span className="text-sm tabular-nums text-muted-foreground">{dishCount}</span>}
            >
              {cart.length === 0 ? (
                <div className="flex flex-col items-center rounded-lg border border-dashed py-6 text-center text-muted-foreground">
                  <ShoppingBag className="mb-2 size-7 opacity-30" aria-hidden />
                  <p className="text-sm">Tap a dish on the menu to add it.</p>
                </div>
              ) : (
                <>
                  <div className="-mt-2 divide-y">
                    {editable.map((item) => (
                      <OrderItemRow key={item.line_id} item={item} onQuantityChange={change} onDelete={(id) => change(id, -9999)} />
                    ))}
                  </div>
                  {locked.length > 0 && (
                    <>
                      <p className="mb-1 mt-3 text-xs font-medium text-muted-foreground">Already with the kitchen</p>
                      <div className="divide-y">
                        {locked.map((item) => (
                          <OrderItemRow key={item.line_id} item={item} onQuantityChange={change} onDelete={(id) => change(id, -9999)} />
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}
              <div className="mt-2">
                {noteOpen ? (
                  <>
                    <label htmlFor="takeaway-note" className="mb-1.5 block text-sm font-medium">
                      Note for the kitchen
                    </label>
                    <textarea
                      id="takeaway-note"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="e.g. Less spicy, extra sauce"
                      rows={2}
                      autoFocus={!note}
                      className="w-full resize-none rounded-lg border bg-background px-3 py-2 text-base placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 md:text-sm"
                    />
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setNoteOpen(true)}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-md text-sm font-medium text-primary-ink hover:underline md:min-h-9 coarse:min-h-11"
                  >
                    <Plus className="size-4" aria-hidden />
                    Add a note
                  </button>
                )}
              </div>
            </Block>

            <Block
              title="Packaging"
              aside={
                canEditMenu && (
                  <button
                    type="button"
                    onClick={() => setEditingList(true)}
                    className="-my-2 inline-flex min-h-11 items-center gap-1.5 rounded-md px-1 text-sm font-medium text-primary-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9 coarse:min-h-11"
                  >
                    <Pencil className="size-3.5" aria-hidden />
                    Edit list
                  </button>
                )
              }
            >
              <p className="-mt-2 mb-2 text-xs text-muted-foreground">Optional. Leave it at 0 if none is charged.</p>
              {packChoices.length === 0 && !packagingChoices.loaded ? (
                <p className="rounded-lg border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">
                  {packagingChoices.failed ? "The packaging list could not be loaded." : "Loading…"}
                </p>
              ) : packChoices.length === 0 ? (
                <p className="rounded-lg border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">
                  {canEditMenu ? "No packaging set up. Add boxes and cups with Edit list." : "No packaging set up."}
                </p>
              ) : (
                <ul className="divide-y">
                  {packChoices.map((o) => {
                    const n = countOf(o.id);
                    return (
                      <li key={o.id} className="flex items-center justify-between gap-3 py-1.5">
                        <span className={cn("min-w-0 text-sm", n === 0 && "text-muted-foreground")}>
                          <span className={cn(n > 0 && "font-medium text-foreground")}>{o.name}</span> · {formatNu(o.price)}
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          <Button type="button" variant="outline" size="icon" className="size-11 md:size-8 coarse:size-11" disabled={n === 0} onClick={() => setPack(o, -1)} aria-label={`One fewer ${o.name}`}>
                            <Minus className="size-3.5" />
                          </Button>
                          <span className="w-6 text-center text-sm font-semibold tabular-nums" aria-live="polite">
                            {n}
                          </span>
                          <Button type="button" variant="outline" size="icon" className="size-11 md:size-8 coarse:size-11" onClick={() => setPack(o, 1)} aria-label={`One more ${o.name}`}>
                            <Plus className="size-3.5" />
                          </Button>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {hasPackaging && (
                <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-2 text-sm md:min-h-9 coarse:min-h-11">
                  <input type="checkbox" checked={waived} onChange={(e) => setWaived(e.target.checked)} className="size-4 accent-[var(--primary)]" />
                  Give the packaging free
                </label>
              )}
            </Block>

            {!existing && (
              <Block title="Payment">
                <Segmented
                  label="When is it paid"
                  value={payNow}
                  onChange={setPayNow}
                  options={[
                    { v: false, label: "Pay later" },
                    { v: true, label: "Pay now" },
                  ]}
                />
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {payNow ? "The customer pays now, for example on the phone." : handover === "delivery" ? "Paid when it is delivered." : "Paid when it is collected."}
                </p>
                {payNow && (
                  <select
                    aria-label="Payment method"
                    value={method}
                    onChange={(e) => setMethod(e.target.value as BankName)}
                    className="mt-2 h-11 w-full rounded-lg border bg-background px-3 text-base md:h-9 md:text-sm coarse:h-11"
                  >
                    {BANK_OPTIONS.map((b) => (
                      <option key={b}>{b}</option>
                    ))}
                  </select>
                )}
                {payNow && method !== "Cash" && (
                  <Input
                    id="takeaway-journal"
                    value={journal}
                    onChange={(e) => setJournal(e.target.value)}
                    placeholder="Transaction / journal number"
                    aria-label="Transaction / journal number"
                    autoComplete="off"
                    className="mt-2 h-11 md:h-9 coarse:h-11"
                  />
                )}
              </Block>
            )}

            {/* The bill, at the end of what scrolls: the foot below keeps only the total. */}
            <div className="mb-4 space-y-1 rounded-lg bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">
              <div className="flex justify-between">
                <span>Dishes</span>
                <span className="tabular-nums">{formatNu(bill.dishes)}</span>
              </div>
              <div className="flex justify-between">
                <span>Service charge {rates.service}%</span>
                <span className="tabular-nums">{formatNu(bill.service)}</span>
              </div>
              <div className="flex justify-between">
                <span>GST {rates.gst}%</span>
                <span className="tabular-nums">{formatNu(bill.gst)}</span>
              </div>
              {hasPackaging && (
                <div className="flex justify-between">
                  <span>Packaging{waived ? " (free)" : ""}</span>
                  <span className={cn("tabular-nums", waived && "line-through")}>{formatNu(bill.packagingFull)}</span>
                </div>
              )}
            </div>
          </div>

          {/* The total and the one button, pinned to the foot of the panel; on a phone to the foot of the screen. */}
          <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background px-4 py-3 shadow-[0_-4px_12px_rgba(60,40,20,0.06)] lg:static lg:z-auto lg:rounded-b-xl lg:bg-card lg:shadow-none">
            {missing > 0 && (
              <p role="status" className="mb-2 text-xs text-destructive">
                {missing === 1 ? "One detail is" : `${missing} details are`} missing above.
              </p>
            )}
            <div className="mb-2.5 flex items-baseline justify-between gap-3">
              <span className="text-sm text-muted-foreground">Total</span>
              <span className="text-base font-semibold tabular-nums">{formatNu(bill.total)}</span>
            </div>
            <Button className="h-11 w-full" onClick={() => void place()} disabled={saving || cart.length === 0 || (!!existing && !hasEntries)}>
              {saving ? "Saving…" : buttonLabel}
            </Button>
          </div>
        </section>
      </div>

      <ConfirmDialog
        open={confirmDiscard}
        title={existing ? "Discard changes?" : dishCount > 0 ? `Discard ${dishCount} item${dishCount !== 1 ? "s" : ""}?` : "Discard this takeaway?"}
        description={
          existing
            ? "Your changes to this takeaway will not be saved. It stays as it was."
            : dishCount > 0
              ? "They have not been sent to the kitchen yet."
              : "What you have filled in will not be kept."
        }
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        destructive
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={() => {
          setConfirmDiscard(false);
          onBack();
        }}
      />

      <PackagingListDialog open={editingList} list={packagingList} onClose={() => setEditingList(false)} onSaved={() => void packagingChoices.reload()} />

      <SizePickerModal
        item={sizeItem}
        onSelect={(item, sizeId, sizeName, price) => {
          addToCart(item, sizeId, sizeName, price);
          setSizeItem(null);
        }}
        onClose={() => setSizeItem(null)}
      />
    </div>
  );
}
