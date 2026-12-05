import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

// Same layout as the loaded Staff page: header, then cards on a phone and a table from sm up.
export function EmployeeSkeleton() {
  return (
    <PageShell>
      <div aria-busy="true" aria-live="polite" className="space-y-6">
        <PageHeader
          title="Staff"
          description="Waiter, kitchen and bar accounts for your restaurant. Each person logs in with their own username."
          actions={<Skeleton className="h-11 w-28 rounded-md md:h-9" />}
        />
        <span className="sr-only">Loading staff</span>
        <ul className="space-y-3 sm:hidden">
          {Array.from({ length: 3 }).map((_, i) => (
            <li key={i} className="space-y-3 rounded-xl border bg-background p-4">
              <div className="flex items-center gap-3">
                <Skeleton className="h-10 w-10 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-3 w-40" />
                </div>
              </div>
              <div className="flex gap-2">
                <Skeleton className="h-11 flex-1" />
                <Skeleton className="h-11 flex-1" />
              </div>
            </li>
          ))}
        </ul>
        <div className="hidden overflow-hidden rounded-xl border sm:block">
          <div className="border-b bg-muted/50 px-6 py-4">
            <Skeleton className="h-4 w-40" />
          </div>
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex items-center gap-4 border-b px-6 py-4 last:border-b-0">
              <Skeleton className="h-9 w-9 rounded-full" />
              <Skeleton className="h-4 w-40" />
              <Skeleton className="ml-auto h-5 w-16 rounded-full" />
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-9 w-20" />
            </div>
          ))}
        </div>
      </div>
    </PageShell>
  );
}
