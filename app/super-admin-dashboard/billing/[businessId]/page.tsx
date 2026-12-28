// app/super-admin-dashboard/billing/[businessId]/page.tsx
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import RestaurantBilling from "@/components/billing/RestaurantBilling";
import { getRestaurantSubscription } from "@/lib/actions/billing/actions";
import { homeAfterRefusal } from "@/lib/auth/refusal";
import { PLATFORM_HOME } from "@/lib/auth/routing";

// One restaurant's subscription, invoices and payments, and what can be done about them.
export default async function RestaurantBillingPage({ params }: { params: Promise<{ businessId: string }> }) {
  const result = await getRestaurantSubscription((await params).businessId);
  if (!result.success) {
    if (result.error === "Not found") notFound();
    redirect(homeAfterRefusal(PLATFORM_HOME, result.error));
  }
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 pb-10 sm:px-6">
      <Link
        href="/super-admin-dashboard/billing"
        className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary-ink underline-offset-4 hover:underline md:min-h-0"
      >
        <ArrowLeft className="size-4" aria-hidden />
        All restaurants
      </Link>
      <RestaurantBilling billing={result.data} />
    </div>
  );
}
