// app/owner-dashboard/billing/page.tsx
import type { Metadata } from "next";
import MyBilling from "@/components/billing/MyBilling";
import { SettleOpenBills } from "@/components/billing/SettleOpenBills";
import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { getMySubscription, getOpenBills } from "@/lib/actions/subscription/actions";
import { requirePagePermission } from "@/lib/auth/page-guard";

export const metadata: Metadata = { title: "Billing" };

// The restaurant's subscription. It opens on every plan and also after the subscription has ended, when it is the page every other one
// leads to (docs/plans/subscription-plans.md, 8.1 and 8.4).
export default async function BillingPage() {
  await requirePagePermission("billing:view");
  const [subscription, open] = await Promise.all([getMySubscription(), getOpenBills()]);
  return (
    <PageShell>
      <PageHeader title="Billing" description="Your plan with Toh Zawa Sho, and its invoices." />
      {open.success && <SettleOpenBills open={open.data} />}
      {subscription.success ? (
        <MyBilling billing={subscription.data} />
      ) : (
        <p role="alert" className="rounded-xl border bg-card px-5 py-6 text-sm">
          {subscription.error === "Not found" ? "Your subscription starts when your restaurant is set up." : subscription.error}
        </p>
      )}
    </PageShell>
  );
}
