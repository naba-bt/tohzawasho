"use client";
// components/billing/MyPlanActions.tsx
// The two things a restaurant can do about its own plan (docs/plans/subscription-plans.md, 6.5 and 6.6): ask for Premium now, and choose
// the plan of the next renewal. Both only prepare something: Premium starts when we have recorded the payment, and a choice on the first
// day of the renewal.
import { useState } from "react";
import { useCan } from "@/components/AuthProvider";
import { ActionDialog, DraftLines, PlanChoices } from "@/components/billing/dialog-parts";
import { Button } from "@/components/ui/shadcn-button";
import { chooseMyNextPlan, upgradeMyPlan } from "@/lib/actions/subscription/actions";
import { addDays, type Day } from "@/lib/plans/days";
import type { InvoiceDraft } from "@/lib/plans/invoicing";
import type { OwnerBilling } from "@/lib/plans/owner-read";
import { PLAN_PRICES } from "@/lib/plans/prices";
import { choiceText, dayText, nu } from "@/lib/plans/words";

const PLAN_IN_SHORT = { basic: "Menu, QR codes and waiter calls", premium: "Also orders, payments, staff and reports" };

export function MyPlanActions({ billing: { summary, next, choosesFrom, upgrade } }: { billing: OwnerBilling }) {
  const mayChange = useCan("billing:manage");
  // The figures the dialog was opened with: the page behind it may be read again while it is open.
  const [open, setOpen] = useState<{ upgrade: InvoiceDraft } | { from: Day } | null>(null);
  const close = () => setOpen(null);
  if (!mayChange || (!upgrade && !choosesFrom)) return null;
  // Premium now, but the renewal that is already paid is for Basic.
  const stays = summary.plan === "premium";
  return (
    <div className="flex flex-wrap gap-2 max-sm:w-full">
      {upgrade && (
        <Button onClick={() => setOpen({ upgrade })} className="max-sm:h-11 max-sm:w-full">
          {stays ? "Stay on Premium" : "Upgrade to Premium"}
        </Button>
      )}
      {choosesFrom && (
        <Button variant="outline" onClick={() => setOpen({ from: choosesFrom })} className="max-sm:h-11 max-sm:w-full">
          {summary.trial ? "Choose your plan" : "Change next plan"}
        </Button>
      )}
      {open && "upgrade" in open && <UpgradeDialog draft={open.upgrade} stays={stays} period={next.period} onClose={close} />}
      {open && "from" in open && <NextPlanDialog summary={summary} next={next} from={open.from} onClose={close} />}
    </div>
  );
}

function UpgradeDialog({ draft, stays, period, onClose }: { draft: InvoiceDraft; stays: boolean; period: OwnerBilling["next"]["period"]; onClose: () => void }) {
  const forDaysLeft = draft.kind === "upgrade";
  const renewal = { plan: "premium", period } as const;
  return (
    <ActionDialog
      title={stays ? "Stay on Premium" : "Upgrade to Premium"}
      description={forDaysLeft ? "You pay the difference for the days you have already paid as Basic." : "Your paid days are over, so this is for a full period."}
      confirmLabel="Get the invoice"
      save={() => upgradeMyPlan({ shown: draft })}
      done={(result) => `Invoice ${result.number} is ready to pay`}
      onClose={onClose}
    >
      <DraftLines draft={draft} />
      <ul className="list-disc space-y-1.5 pl-5 text-sm">
        <li>{stays ? "Nothing changes until we have recorded your payment." : "Premium starts when we have recorded your payment. Until then nothing changes."}</li>
        {forDaysLeft && (
          <li>
            From {dayText(addDays(draft.covers_to, 1))} you renew as {choiceText(renewal)}, for <span className="whitespace-nowrap">{nu(PLAN_PRICES.premium[period])}</span>.
          </li>
        )}
      </ul>
    </ActionDialog>
  );
}

function NextPlanDialog({ summary, next, from, onClose }: Pick<OwnerBilling, "summary" | "next"> & { from: Day; onClose: () => void }) {
  const [choice, setChoice] = useState(next);
  const ended = summary.state === "grace" || summary.state === "expired";
  const starts = ended ? "It starts when we have recorded your payment." : `It starts on ${dayText(from)}. Until then nothing changes.`;
  return (
    <ActionDialog
      title={summary.trial ? "Your plan after the free trial" : "Your next plan"}
      description={`${starts} You can change it again until you have paid for it.`}
      confirmLabel="Save"
      save={() => chooseMyNextPlan(choice)}
      done={() => `Your next plan is ${choiceText(choice)}`}
      onClose={onClose}
    >
      <PlanChoices choice={choice} onChange={setChoice} details={PLAN_IN_SHORT} />
      {summary.plan === "premium" && choice.plan === "basic" && (
        <p className="rounded-lg bg-status-pay-soft px-3 py-2.5 text-sm text-status-pay-ink">
          With Basic, your staff can no longer sign in, guests can no longer order from their phones, and orders, payments and reports are closed.
          Everything is kept, and comes back with Premium.
        </p>
      )}
    </ActionDialog>
  );
}
