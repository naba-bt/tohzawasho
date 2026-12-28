"use client";
// components/billing/SettleOpenBills.tsx
// The bills and tables that were open when the restaurant moved to Basic (docs/plans/subscription-plans.md, 6.6), on Billing and on Tables. For
// some days they can still be paid, written off or closed here, because the Orders page is part of Premium.
import { useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import toast from "react-hot-toast";
import PaymentDialog from "@/components/order/PaymentDialog";
import WriteOffStep, { writeOffQuestion } from "@/components/requests/WriteOffDialog";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ResponsiveModal } from "@/components/ui/ResponsiveModal";
import { Button } from "@/components/ui/shadcn-button";
import { closeTable, writeOffUnpaidTab } from "@/lib/actions/session/actions";
import { markServedToSettle } from "@/lib/actions/subscription/actions";
import { cancelTakeaway } from "@/lib/actions/takeaway/actions";
import { attempt } from "@/lib/client/stale-build";
import type { OpenBill, OpenBills, OpenVisit } from "@/lib/orders/settle";
import { momentText, nu } from "@/lib/plans/words";
import type { OrderItemDetail } from "@/lib/types/order";
import { statusCounts } from "@/lib/utils/table-status";

type Open =
  | { what: "serve" | "writeOff" | "cancel"; bill: OpenBill }
  | { what: "pay"; orderId: string; items: OrderItemDetail[]; total: number }
  | { what: "close"; visit: OpenVisit };

type Answer = { success: boolean; error?: string };

const nameOf = (bill: OpenBill): string => (bill.takeaway ? `Takeaway for ${bill.customerName}` : `Table ${bill.tableNumber}`);

export function SettleOpenBills({ open: { until, bills, visits } }: { open: OpenBills }) {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, start] = useTransition();
  const close = () => setOpen(null);

  /** Runs one of the changes and reads the list again, whatever came of it: it may have been settled on another phone. */
  const run = (change: () => Promise<Answer>, done: string) =>
    start(async () => {
      const called = await attempt(change);
      if (!called.ok) {
        if (!called.stale) toast.error("We could not confirm that. Look at the list before you tap again.");
      } else if (called.value.success) toast.success(done);
      else toast.error(called.value.error ?? "That did not work. Try again.");
      close();
      router.refresh();
    });

  const pay = (bill: OpenBill) =>
    setOpen(bill.items.some((dish) => dish.status !== "served") ? { what: "serve", bill } : { what: "pay", orderId: bill.orderId, items: bill.items, total: bill.total });

  const serve = (bill: OpenBill) =>
    start(async () => {
      const called = await attempt(() => markServedToSettle(bill.orderId));
      if (called.ok && called.value.ok) {
        setOpen({ what: "pay", orderId: bill.orderId, items: called.value.items, total: called.value.total });
        return;
      }
      if (called.ok && !called.value.ok) toast.error(called.value.error);
      if (!called.ok && !called.stale) toast.error("We could not confirm that. Try again.");
      close();
      router.refresh();
    });

  return (
    <section aria-labelledby="settle-title" className="overflow-hidden rounded-2xl border border-status-pay-dot/40 bg-card shadow-sm">
      <div className="bg-status-pay-soft px-5 py-4 text-status-pay-ink">
        <h2 id="settle-title" className="text-base font-semibold">
          Settle open bills
        </h2>
        <p className="mt-0.5 text-pretty text-sm">These were open when you moved to Basic. You can settle them here until {momentText(new Date(until))}.</p>
      </div>
      <ul className="divide-y">
        {bills.map((bill) => (
          <li key={bill.orderId} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4">
            <div className="min-w-0 text-sm">
              <p className="break-words font-semibold">{nameOf(bill)}</p>
              <p className="text-muted-foreground">
                <span className="font-medium tabular-nums text-foreground">{nu(bill.total)}</span>, opened {momentText(new Date(bill.openedAt))}
              </p>
            </div>
            <div className="flex flex-wrap gap-2 max-sm:w-full">
              <Button size="sm" onClick={() => pay(bill)} disabled={bill.items.length === 0} className="max-sm:h-11 max-sm:flex-1">
                Record payment
              </Button>
              <Button size="sm" variant="outline" onClick={() => setOpen({ what: bill.takeaway ? "cancel" : "writeOff", bill })} className="max-sm:h-11 max-sm:flex-1">
                {bill.takeaway ? "Cancel it" : "Write off"}
              </Button>
            </div>
          </li>
        ))}
        {visits.map((visit) => (
          <li key={visit.sessionId} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4">
            <div className="min-w-0 text-sm">
              <p className="break-words font-semibold">Table {visit.tableNumber}</p>
              <p className="text-muted-foreground">No bill, opened {momentText(new Date(visit.openedAt))}</p>
            </div>
            <Button size="sm" variant="outline" onClick={() => setOpen({ what: "close", visit })} className="max-sm:h-11 max-sm:w-full">
              Close table
            </Button>
          </li>
        ))}
      </ul>

      {open?.what === "serve" && (
        <ConfirmDialog
          open
          title="Were all the dishes served?"
          description={`Some dishes of ${nameOf(open.bill)} are not marked as served. A bill can only be paid once they are.`}
          confirmLabel="Yes, all served"
          cancelLabel="Go back"
          isPending={busy}
          onConfirm={() => serve(open.bill)}
          onCancel={close}
        />
      )}
      {open?.what === "pay" && (
        <PaymentDialog
          orderId={open.orderId}
          orderItems={open.items}
          totalAmount={open.total}
          onClose={() => {
            close();
            router.refresh();
          }}
          onSuccess={(paymentId) => {
            close();
            if (paymentId) router.push(`/receipt/${paymentId}?returnTo=${encodeURIComponent(pathname)}`);
            else router.refresh();
          }}
        />
      )}
      {open?.what === "writeOff" && (
        <ResponsiveModal
          open
          locked={busy}
          onOpenChange={(next) => !next && close()}
          title={writeOffQuestion(open.bill.tableNumber ?? "")}
          description="Close this bill without a payment"
        >
          <WriteOff
            bill={open.bill}
            busy={busy}
            onCancel={close}
            onConfirm={(note) => run(() => writeOffUnpaidTab({ orderId: open.bill.orderId, note, expectedTotal: open.bill.total }), "The bill is written off")}
          />
        </ResponsiveModal>
      )}
      {open?.what === "cancel" && (
        <ConfirmDialog
          open
          destructive
          title="Cancel this takeaway?"
          description={`${nameOf(open.bill)}, ${nu(open.bill.total)}, will not be charged. This cannot be undone.`}
          confirmLabel="Cancel takeaway"
          cancelLabel="Keep it"
          isPending={busy}
          onConfirm={() => run(() => cancelTakeaway({ order_id: open.bill.orderId }), "The takeaway is cancelled")}
          onCancel={close}
        />
      )}
      {open?.what === "close" && (
        <ConfirmDialog
          open
          title={`Close Table ${open.visit.tableNumber}?`}
          description="Nothing is on its bill. The guests' visit ends."
          confirmLabel="Close table"
          isPending={busy}
          onConfirm={() => run(() => closeTable({ tableId: open.visit.tableId, sessionId: open.visit.sessionId }), "The table is closed")}
          onCancel={close}
        />
      )}
    </section>
  );
}

function WriteOff({ bill, busy, onCancel, onConfirm }: { bill: OpenBill; busy: boolean; onCancel: () => void; onConfirm: (note: string) => void }) {
  const { pending, preparing, ready, served } = statusCounts(bill.items);
  return (
    <WriteOffStep
      titleInHeader
      tableNumber={bill.tableNumber ?? ""}
      tab={{ total: bill.total, waiting: pending, preparing, ready, served }}
      busy={busy}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
