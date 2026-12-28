// app/super-admin-dashboard/billing/page.tsx
import { redirect } from "next/navigation";
import BillingOverview from "@/components/billing/BillingOverview";
import { CompanyDetailsNotice } from "@/components/billing/CompanyDetailsNotice";
import { getSubscriptions } from "@/lib/actions/billing/actions";
import { homeAfterRefusal } from "@/lib/auth/refusal";
import { PLATFORM_HOME } from "@/lib/auth/routing";

// Every restaurant's subscription. Both platform roles see it; what can be changed on a restaurant's own page needs
// platform:billing.manage.
export default async function BillingPage() {
  const result = await getSubscriptions();
  if (!result.success) redirect(homeAfterRefusal(PLATFORM_HOME, result.error));
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 pb-10 sm:px-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Billing</h1>
        <p className="text-sm text-muted-foreground">Every restaurant&apos;s plan, what is due, and what was paid.</p>
      </div>
      <CompanyDetailsNotice />
      <BillingOverview overview={result.data} />
    </div>
  );
}
