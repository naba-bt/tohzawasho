import { PageShell } from "@/components/owner-nav/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

// The Menu page while it loads, laid out like the loaded page (menu-setup-client.tsx): the header and its three buttons;
// from 1024px the categories on the left and the dishes beside them (from 1440px Sold out on the right too); narrower:
// chips, then the dishes. Each category is a card with its icon, name and dishes.
function CategoryCard() {
  return (
    <div className="flex items-center gap-3 rounded-xl border bg-background px-4 py-4 shadow-sm">
      <Skeleton className="size-9 shrink-0 rounded-lg" />
      <div className="min-w-0 flex-1 space-y-2">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-3.5 w-44 max-w-full" />
      </div>
      <Skeleton className="hidden h-5 w-14 rounded-md sm:block" />
      <Skeleton className="size-5 shrink-0 rounded" />
      <Skeleton className="size-5 shrink-0 rounded" />
    </div>
  );
}

export function MenuSkeleton() {
  return (
    <PageShell animate={false}>
      {/* The header, as PageHeader lays it out; the line under the title is the dish count, so it is a grey bar. */}
      <div className="flex flex-wrap items-start justify-between gap-3 md:pr-14">
        <div className="min-w-0 space-y-1">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Menu</h1>
          <div className="flex h-5 items-center">
            <Skeleton className="h-4 w-64 max-w-full" />
          </div>
        </div>
        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
          <Skeleton className="h-11 w-[7.5rem] rounded-md md:h-9" />
          <Skeleton className="h-11 w-24 rounded-md md:h-9" />
          {/* Preview: from 768px only */}
          <Skeleton className="hidden h-9 w-36 rounded-md md:block" />
        </div>
      </div>

      <div
        aria-busy="true"
        className="grid gap-6 lg:grid-cols-[11rem_minmax(0,1fr)] lg:items-start min-[1100px]:grid-cols-[13rem_minmax(0,1fr)] min-[1280px]:grid-cols-[13rem_minmax(0,1fr)_16rem] min-[1440px]:grid-cols-[13rem_minmax(0,1fr)_19rem]"
      >
        <span className="sr-only" role="status">
          Loading menu
        </span>
        <div className="hidden space-y-3 rounded-lg border border-dashed p-4 min-[1280px]:order-3 min-[1280px]:block">
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-4/5" />
        </div>

        <div className="hidden rounded-xl border bg-background p-2 lg:order-1 lg:block">
          <div className="flex items-center justify-between px-3 py-2.5">
            <Skeleton className="h-5 w-24" />
            <Skeleton className="size-5 rounded" />
          </div>
          {Array.from({ length: 10 }, (_, i) => (
            <div key={i} className="flex h-9 items-center justify-between px-3">
              <Skeleton className={i % 3 === 0 ? "h-4 w-20" : i % 3 === 1 ? "h-4 w-24" : "h-4 w-16"} />
              <Skeleton className="h-4 w-4" />
            </div>
          ))}
        </div>

        <div className="flex min-w-0 flex-col gap-6 lg:order-2">
          <div className="flex flex-wrap items-center gap-2">
            <Skeleton className="h-11 min-w-[12rem] flex-1 rounded-lg md:h-9" />
            <Skeleton className="h-11 w-44 rounded-lg md:h-9" />
          </div>
          {/* The category chips, below 1024px */}
          <div className="flex gap-2 overflow-hidden lg:hidden">
            {["w-16", "w-20", "w-28", "w-24", "w-20", "w-24"].map((w, i) => (
              <Skeleton key={i} className={`h-11 shrink-0 rounded-full ${w}`} />
            ))}
          </div>
          <div className="space-y-4">
            {Array.from({ length: 6 }, (_, i) => (
              <CategoryCard key={i} />
            ))}
          </div>
        </div>
      </div>
    </PageShell>
  );
}
