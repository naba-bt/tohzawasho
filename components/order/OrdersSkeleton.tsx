import { PageShell } from "@/components/owner-nav/page-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { TAKEAWAY_ENABLED } from "@/components/order/takeaway/flag";

// The Orders page while its tables load, laid out like the loaded page (order-client.tsx) so nothing jumps when it
// arrives: the title with Find table and the buttons beside it, the Requests column on the right from 1280px (a bar above
// the tables below that), the tabs, the Ready to serve rows, then the takeaways and the table cards (on a phone, the
// table rows). `requests`: whether to keep room for the Requests column; only the owner has it, and the route's loading
// screen does not know who is signed in, so it keeps the room (the owner is the one who mostly sees this page).
function Heading({ width }: { width: string }) {
  return (
    <div className="mb-3.5 flex h-[1.625rem] items-center gap-2">
      <Skeleton className={`h-5 ${width}`} />
      <Skeleton className="h-4 w-6 rounded-full" />
    </div>
  );
}

function ServeRows({ rows }: { rows: number }) {
  return (
    <ul className="overflow-hidden rounded-xl border border-border/60 bg-background shadow-sm">
      {Array.from({ length: rows }, (_, i) => (
        <li
          key={i}
          className="flex items-center gap-3 border-b border-l-[3px] border-b-border/60 border-l-border px-3 py-2.5 last:border-b-0 sm:gap-4"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1.5 py-0.5 sm:flex-row sm:items-start sm:gap-5">
            <div className="flex items-center gap-2 pt-0.5 sm:block sm:w-28 sm:shrink-0 sm:space-y-1.5">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-3 w-14" />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5 pt-0.5">
              <Skeleton className="h-4 w-full max-w-[16rem]" />
              <Skeleton className="h-3 w-24" />
            </div>
          </div>
          <Skeleton className="h-9 w-[6.5rem] shrink-0" />
        </li>
      ))}
    </ul>
  );
}

function TableCard() {
  return (
    <div className="flex min-h-[5.5rem] flex-col justify-between gap-3 rounded-xl border border-border/60 bg-background px-4 py-3 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-4 w-20" />
      </div>
      <div className="flex items-end justify-between gap-2">
        <div className="flex gap-1.5">
          <Skeleton className="h-5 w-24 rounded-full" />
          <Skeleton className="h-5 w-20 rounded-full" />
        </div>
        <Skeleton className="h-3 w-14" />
      </div>
    </div>
  );
}

export default function OrdersSkeleton({ requests = true }: { requests?: boolean }) {
  return (
    <PageShell animate={false}>
      {/* The header, as PageHeader lays it out; the line under the title is a count, so it is a grey bar. */}
      <div className="flex flex-wrap items-start justify-between gap-3 md:pr-14">
        <div className="min-w-0 space-y-1">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Orders</h1>
          <div className="flex h-5 items-center">
            <Skeleton className="h-4 w-52" />
          </div>
        </div>
        <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto sm:max-w-full">
          <Skeleton className="h-11 w-full rounded-md sm:w-52 md:h-9" />
          {requests && <Skeleton className="h-11 w-36 rounded-md md:h-9" />}
          <Skeleton className="h-11 w-40 rounded-md md:h-9" />
        </div>
      </div>

      <div
        role="status"
        aria-busy="true"
        aria-label="Loading orders"
        className={requests ? "grid gap-4 xl:grid-cols-[minmax(0,1fr)_20rem] 2xl:grid-cols-[minmax(0,1fr)_22rem]" : undefined}
      >
        {requests && (
          <div className="rounded-xl border bg-muted/40 xl:order-2 xl:sticky xl:top-4 xl:min-h-[calc(100dvh-12.5rem)]">
            <div className="flex min-h-11 items-center justify-between gap-3 px-3 py-2.5 xl:h-[2.375rem] xl:min-h-0 xl:px-4 xl:pb-0 xl:pt-2">
              <Skeleton className="h-5 w-24" />
              <Skeleton className="h-4 w-24 xl:hidden" />
            </div>
          </div>
        )}

        <div className="min-w-0 xl:order-1">
          <div className="mb-6 grid grid-cols-2 gap-1 rounded-lg border bg-background p-1 shadow-sm sm:grid-cols-3 md:gap-0.5 md:p-0.5 lg:flex lg:flex-wrap lg:items-center">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="flex h-11 flex-auto items-center justify-center px-2.5 md:h-8">
                <Skeleton className={i === 0 ? "h-4 w-12" : "h-4 w-20"} />
              </div>
            ))}
          </div>

          {/* Phone: Ready to serve, then a row per table */}
          <div className="max-w-2xl md:hidden">
            <div className="mb-6">
              <Heading width="w-32" />
              <ServeRows rows={3} />
            </div>
            <div className="space-y-3">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="space-y-2 rounded-xl border px-4 py-3">
                  <div className="flex items-center gap-3">
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="h-3 w-16" />
                    <Skeleton className="ml-auto h-4 w-16" />
                  </div>
                  <div className="flex gap-1.5">
                    <Skeleton className="h-5 w-24 rounded-full" />
                    <Skeleton className="h-5 w-20 rounded-full" />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* From 768px: Ready to serve, the takeaways, then a section of table cards */}
          <div className="hidden md:block">
            <div className="mb-10">
              <Heading width="w-32" />
              <ServeRows rows={4} />
            </div>
            {TAKEAWAY_ENABLED && (
              <div className="mb-10">
                <Heading width="w-24" />
                <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3">
                  {Array.from({ length: 3 }, (_, i) => (
                    <TableCard key={i} />
                  ))}
                </div>
              </div>
            )}
            <Heading width="w-28" />
            <div
              className={
                requests
                  ? "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-2 min-[1500px]:grid-cols-3 min-[1900px]:grid-cols-4"
                  : "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 min-[1900px]:grid-cols-5"
              }
            >
              {Array.from({ length: 6 }, (_, i) => (
                <TableCard key={i} />
              ))}
            </div>
          </div>
        </div>
      </div>
    </PageShell>
  );
}
