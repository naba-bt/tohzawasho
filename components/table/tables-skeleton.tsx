import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

// Same layout as the loaded Tables page: header, then a grid of table cards (name, status, actions).
export function TablesSkeleton() {
  return (
    <PageShell>
      <div aria-busy="true" aria-live="polite" className="space-y-6">
        <PageHeader
          title="Tables"
          description="Add tables, then print a QR card for each one so guests can open your menu from their seat."
          actions={<Skeleton className="h-11 w-28 rounded-md md:h-9" />}
        />
        <span className="sr-only">Loading tables</span>
        {/* From 1280px the steps box sits in a column on the right, as on the loaded page */}
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_18rem] xl:items-start">
          <div className="min-w-0">
            <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))]">
              {Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={i}
                  className="overflow-hidden rounded-xl border border-border/60 bg-background"
                >
                  <div className="space-y-2 px-3 pb-2 pt-3">
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="h-3 w-14" />
                  </div>
                  <div className="flex items-center gap-1 border-t border-border/60 p-1.5">
                    <Skeleton className="h-11 flex-1 md:h-9" />
                    <Skeleton className="h-11 flex-1 md:h-9" />
                    <Skeleton className="h-11 w-11 md:h-9 md:w-9" />
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="hidden space-y-2 rounded-lg bg-muted/50 px-4 py-3 xl:block">
            <Skeleton className="h-5 w-36" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-full" />
          </div>
        </div>
      </div>
    </PageShell>
  );
}
