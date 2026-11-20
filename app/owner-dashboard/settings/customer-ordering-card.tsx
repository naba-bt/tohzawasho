"use client";

// "Let guests order from their phones" (plan 7.11): the restaurant's own switch for customer ordering, off by
// default, and the one-tap pause for a rush. Off, the whole feature is invisible to guests. On, a guest scans the
// QR on the table and sends orders from the phone; the owner answers each table's first order on the Requests
// tab, and nothing reaches the kitchen or the bar until the owner accepts it. Paused, guests can still look at
// the menu, nothing new is sent, and the owner carries on as usual.

import { useCallback, useEffect, useState, useTransition } from "react";
import { Smartphone } from "lucide-react";
import toast from "react-hot-toast";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/shadcn-button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { getCustomerOrdering, setCustomerOrdering, type CustomerOrdering } from "@/lib/actions/settings/actions";

export default function CustomerOrderingCard() {
  const [state, setState] = useState<CustomerOrdering | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmOn, setConfirmOn] = useState(false);
  const [isPending, startTransition] = useTransition();

  const load = useCallback(async () => {
    const result = await getCustomerOrdering();
    if (result.success && result.data) setState(result.data);
    else setError(result.error ?? "Failed to load");
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    return () => clearTimeout(first);
  }, [load]);

  const change = (next: { enabled?: boolean; paused?: boolean }, done: string) =>
    startTransition(async () => {
      const result = await setCustomerOrdering(next);
      if (result.success && result.data) {
        setState(result.data);
        toast.success(done);
      } else toast.error(result.error ?? "Failed to save");
    });

  return (
    <Card className="p-6">
      <div className="mb-4 flex items-center gap-2">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10">
          <Smartphone className="h-5 w-5 text-primary" />
        </div>
        <div>
          <h2 className="text-base font-semibold">Ordering from guests&apos; phones</h2>
          <p className="text-xs text-muted-foreground">Guests scan the QR on their table and send their order from the phone</p>
        </div>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}
      {state === null && !error && <div className="h-16 animate-pulse rounded bg-muted" />}

      {state && (
        <div className="space-y-4">
          <div role="radiogroup" aria-label="Ordering from guests' phones" className="grid grid-cols-2 gap-2">
            {(
              [
                [false, "Off"],
                [true, "On"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={label}
                type="button"
                role="radio"
                aria-checked={state.enabled === value}
                disabled={isPending}
                onClick={() => {
                  if (state.enabled === value) return;
                  if (value) setConfirmOn(true);
                  else change({ enabled: false }, "Ordering from phones is off");
                }}
                className={`rounded-lg border px-2 py-2 text-sm font-medium disabled:opacity-40 ${
                  state.enabled === value ? "bg-primary text-primary-foreground" : "text-muted-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {state.enabled ? (
            <>
              <p className="text-xs text-muted-foreground">
                You answer each table&apos;s first order on the Requests tab of the Orders screen. Nothing reaches the
                kitchen or the bar until you accept it. You can still take orders yourself, and guests can still pay.
              </p>
              <Button
                variant={state.paused ? "default" : "outline"}
                disabled={isPending}
                onClick={() =>
                  change(
                    { paused: !state.paused },
                    state.paused ? "Ordering from phones is back on" : "Ordering from phones is paused",
                  )
                }
                className="w-full"
              >
                {state.paused ? "Ordering is paused. Resume" : "Pause ordering for a while"}
              </Button>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              Off: guests see the menu and can make a list to show you, but cannot send orders. Turn it on when your
              staff are ready (try the Practice table first).
            </p>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmOn}
        title="Let guests order from their phones?"
        description="Guests at your tables will be able to send orders from their phones. You will answer each table's first order on the Requests tab, and nothing reaches the kitchen until you accept it. You can pause or turn it off at any time."
        confirmLabel="Turn on"
        onCancel={() => setConfirmOn(false)}
        onConfirm={() => {
          setConfirmOn(false);
          change({ enabled: true }, "Ordering from phones is on");
        }}
      />
    </Card>
  );
}
