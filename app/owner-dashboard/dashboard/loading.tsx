import { PageShell } from "@/components/owner-nav/page-shell";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/owner-nav/page-header";

// Shown while the server gathers today's numbers (the sidebar and header are already
// on screen). Same blocks, in the same order, as the loaded dashboard so nothing jumps.
export default function DashboardLoading() {
  return (
    <PageShell animate={false}>
      {/* The same header as the loaded page (dashboard-client.tsx), so it sits in the same place. */}
      <PageHeader rise={false} title="Dashboard" description="Sales, orders and your best dishes, for today or any period you choose." />
      {/* Hidden from the eye and out of the flow (a first child in a spaced stack would push the blocks below it down). */}
      <p className="sr-only" role="status">
        Loading dashboard
      </p>

      {/* Period control and summary line: the control's real size, and the line's 24px row */}
      <div aria-busy="true" className="space-y-3">
        <Skeleton className="h-[2.875rem] w-full rounded-lg sm:w-[26.75rem]" />
        <div className="flex min-h-6 items-center">
          <Skeleton className="h-4 w-56" />
        </div>
      </div>

      <div aria-busy="true" className="space-y-6">
        {/* Key numbers: Revenue and Busiest hour across the row on a phone, the other two side by side; four in a row from 1024px. Same card size as the
            loaded ones: the label and icon at the top, the number and its caption at the bottom. */}
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Card
                key={i}
                className={`flex min-h-[8.5rem] flex-col rounded-2xl sm:min-h-[9.5rem] ${i === 0 || i === 3 ? "max-lg:col-span-2" : ""}`}
              >
                <CardContent className="flex flex-1 flex-col p-4 sm:p-5">
                  <div className="flex items-start justify-between gap-2">
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="size-8 rounded-full sm:size-9" />
                  </div>
                  <Skeleton className="mt-auto h-7 w-28" />
                  <Skeleton className="mt-2 h-3 w-16" />
                </CardContent>
              </Card>
            ))}
          </div>
          <Skeleton className="h-5 w-72 max-w-full" />
        </div>

        {/* Chart and lists share one grid, as on the loaded page: one then two columns, three from 1280px */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {/* Revenue chart: two thirds of the first row from 1280px, with the first list beside it */}
          <Card className="rounded-2xl md:col-span-2 xl:col-span-2">
            <CardHeader className="pb-0">
              <Skeleton className="h-6 w-40" />
            </CardHeader>
            <CardContent>
              <Skeleton className="mt-14 h-48 w-full" />
              <Skeleton className="mt-2 h-5 w-full" />
            </CardContent>
          </Card>

          {Array.from({ length: 4 }, (_, i) => (
            <Card key={i} className="rounded-2xl">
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
