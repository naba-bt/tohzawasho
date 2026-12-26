import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

// The Billing page while it loads: the plan, what it includes beside it on a wide screen, and the invoices.
export default function Loading() {
  return (
    <PageShell animate={false}>
      <PageHeader rise={false} title="Billing" description="Your plan with Toh Zawa Sho, and its invoices." />
      <div aria-busy="true" className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <Skeleton className="h-72 rounded-2xl" />
        <Skeleton className="h-64 rounded-2xl xl:row-span-2" />
        <Skeleton className="h-40 rounded-2xl" />
        <span className="sr-only" role="status">
          Loading your subscription
        </span>
      </div>
    </PageShell>
  );
}
