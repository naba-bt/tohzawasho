"use client";

// "Ordering from guests' phones" (plan 7.11). Whether a restaurant has this feature is decided by the Toh Zawa
// Sho team (super admin), not by the owner: it is a plan feature. So this card only SHOWS which it is, and has no
// controls. Where it is switched on, a guest scans the QR on the table and sends orders from the phone; the owner
// answers each table's first order on the Requests tab, and nothing reaches the kitchen or the bar until the owner
// accepts it. Where it is not, guests only see the menu.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Check, Lock, Smartphone } from "lucide-react";
import { getCustomerOrdering } from "@/lib/actions/settings/actions";
import { EmptyNote, SectionError, SectionSkeleton, SettingsSection, StatusPill, StepNumber } from "./settings-ui";

export default function CustomerOrderingCard() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const result = await getCustomerOrdering();
    if (result.success && result.data) setEnabled(result.data.enabled);
    else setError(result.error ?? "Failed to load");
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    return () => clearTimeout(first);
  }, [load]);

  return (
    <SettingsSection
      icon={Smartphone}
      title="Ordering from phones"
      description="Guests scan the QR on their table and send their order from the phone."
      aside={
        enabled === true ? (
          <StatusPill tone="good">
            <Check className="size-3" strokeWidth={2.5} aria-hidden />
            Included in your plan
          </StatusPill>
        ) : enabled === false ? (
          <StatusPill>
            <Lock className="size-3" aria-hidden />
            Not in your plan
          </StatusPill>
        ) : undefined
      }
    >
      {error && <SectionError message={error} onRetry={load} />}
      {enabled === null && !error && <SectionSkeleton rows={1} />}

      {enabled === true && (
        <div className="space-y-4">
          <ol className="space-y-3 text-sm">
            {[
              "A guest scans the QR on the table and builds a list.",
              "You accept the table's first order on the Requests tab.",
              "From then on their orders go straight to the kitchen and bar.",
            ].map((step, i) => (
              <li key={step} className="flex items-start gap-3">
                <StepNumber n={i + 1} />
                <span className="text-muted-foreground">{step}</span>
              </li>
            ))}
          </ol>
          <Link
            href="/owner-dashboard/order"
            className="group inline-flex items-center gap-1.5 rounded-sm text-sm font-semibold text-copper-800 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            Go to Orders
            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
          </Link>
        </div>
      )}

      {enabled === false && (
        <EmptyNote icon={Lock} title="Guests can look at your menu, but not order from it">
          Ordering from phones isn&apos;t part of your current plan. Contact the Toh Zawa Sho team to have it switched on.
        </EmptyNote>
      )}
    </SettingsSection>
  );
}
