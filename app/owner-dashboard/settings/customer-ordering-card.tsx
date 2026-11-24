"use client";

// "Ordering from guests' phones" (plan 7.11). Whether a restaurant has this feature is decided by the Toh Zawa Sho
// team (super admin), not by the owner: it is a plan feature. So this card only SHOWS which it is, and has no
// controls. Where it is switched on, a guest scans the QR on the table and sends orders from the phone; the owner
// answers each table's first order on the Requests tab, and nothing reaches the kitchen or the bar until the owner
// accepts it. Where it is not, guests only see the menu.

import { useEffect, useState } from "react";
import { Smartphone } from "lucide-react";
import { Card } from "@/components/ui/card";
import { getCustomerOrdering } from "@/lib/actions/settings/actions";

export default function CustomerOrderingCard() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const first = setTimeout(async () => {
      const result = await getCustomerOrdering();
      if (cancelled) return;
      if (result.success && result.data) setEnabled(result.data.enabled);
      else setError(result.error ?? "Failed to load");
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(first);
    };
  }, []);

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
      {enabled === null && !error && <div className="h-16 animate-pulse rounded bg-muted" />}

      {enabled === false && (
        <p className="text-sm text-muted-foreground">
          Not included in your plan. Guests can look at the menu but cannot order from their phones. To have this
          feature switched on, please contact the Toh Zawa Sho team.
        </p>
      )}

      {enabled === true && (
        <p className="text-sm text-muted-foreground">
          Included in your plan. You answer each table&apos;s first order on the Requests tab of the Orders screen.
          Nothing reaches the kitchen or the bar until you accept it. You can still take orders yourself, and guests
          can still pay.
        </p>
      )}
    </Card>
  );
}
