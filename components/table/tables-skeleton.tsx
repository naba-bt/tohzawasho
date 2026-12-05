import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

// Same layout as the loaded Tables page (tables-client.tsx): the header with search, QR cards and Add table, a group
// heading, then the grid of table cards (the table drawing, and its QR, edit and delete buttons along the bottom).
export function TablesSkeleton() {
  return (
    <PageShell animate={false}>
      <PageHeader
        rise={false}
        title="Tables"
        description="Add tables, then print a QR card for each one so guests can open your menu from their seat."
        actions={
          <>
            <Skeleton className="h-11 w-full rounded-md sm:w-56 md:h-9" />
            <Skeleton className="h-11 w-32 rounded-md md:h-9" />
            <Skeleton className="h-11 w-28 rounded-md md:h-9" />
          </>
        }
      />
      <div aria-busy="true" className="min-w-0 space-y-6">
        <section className="space-y-2.5">
          <div className="flex items-center gap-2">
            <Skeleton className="h-4 w-10" />
            <Skeleton className="h-5 w-7 rounded-full" />
          </div>
          <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]">
            {Array.from({ length: 12 }).map((_, i) => (
              <div
                key={i}
                className="flex flex-col overflow-hidden rounded-xl border border-border/60 bg-background shadow-sm"
              >
                <div className="px-3 pb-2 pt-3">
                  <Skeleton className="mx-auto aspect-[160/84] w-full max-w-[11rem] rounded-lg" />
                </div>
                <div className="mt-auto grid grid-cols-3 items-center gap-1 border-t border-border/60 p-1.5">
                  {[0, 1, 2].map((j) => (
                    <div key={j} className="flex h-11 items-center justify-center md:h-9">
                      <Skeleton className="size-[1.125rem] rounded" />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
        <span className="sr-only" role="status">
          Loading tables
        </span>
      </div>
    </PageShell>
  );
}
