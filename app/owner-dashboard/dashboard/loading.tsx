import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

// Shown while the server gathers today's numbers (the sidebar and header are already
// on screen). Same blocks, in the same order, as the loaded dashboard so nothing jumps.
export default function DashboardLoading() {
  return (
    <PageShell>
      <PageHeader title="Dashboard" />

      <div aria-busy="true" aria-live="polite" className="space-y-6">
        <p className="sr-only" role="status">
          Loading dashboard
        </p>

        {/* Period control and summary line */}
        <div className="space-y-3">
          <Skeleton className="h-12 w-full sm:h-12 sm:w-[26rem]" />
          <Skeleton className="h-5 w-56" />
        </div>

        {/* Key numbers: 2x2 on a phone */}
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Card key={i}>
                <CardContent className="space-y-3 p-4 sm:p-5">
                  <Skeleton className="h-4 w-20" />
                  <Skeleton className="h-7 w-28" />
                  <Skeleton className="h-3 w-16" />
                </CardContent>
              </Card>
            ))}
          </div>
          <Skeleton className="h-5 w-72 max-w-full" />
        </div>

        {/* Chart and lists share one grid, as on the loaded page: one then two columns, three from 1280px */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {/* Revenue chart: two thirds of the first row from 1280px, with the first list beside it */}
          <Card className="md:col-span-2 xl:col-span-2">
            <CardHeader className="pb-0">
              <Skeleton className="h-6 w-40" />
            </CardHeader>
            <CardContent>
              <Skeleton className="mt-14 h-48 w-full" />
              <Skeleton className="mt-2 h-5 w-full" />
            </CardContent>
          </Card>

          {Array.from({ length: 4 }, (_, i) => (
            <Card key={i}>
              <CardHeader className="pb-3">
                <Skeleton className="h-6 w-36" />
              </CardHeader>
              <CardContent className="space-y-4">
                {Array.from({ length: 3 }, (_, j) => (
                  <Skeleton key={j} className="h-10 w-full" />
                ))}
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </PageShell>
  );
}
