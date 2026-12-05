import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

// Same layout as the loaded Staff page (employee-client.tsx): the header with its count and Add button, then a card per
// person on a phone and, from sm up, the same table with the same columns (its headings are real text: they never change).
export function EmployeeSkeleton() {
  return (
    <PageShell animate={false}>
      <PageHeader
        rise={false}
        title="Staff"
        description="Waiter, kitchen and bar accounts for your restaurant. Each person logs in with their own username."
        actions={
          <>
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-11 w-32 rounded-md md:h-9" />
          </>
        }
      />
      <div aria-busy="true">
        <span className="sr-only" role="status">
          Loading staff
        </span>
        <ul className="space-y-3 sm:hidden">
          {Array.from({ length: 3 }).map((_, i) => (
            <li key={i} className="rounded-xl border bg-background p-4 shadow-sm">
              <div className="flex items-center gap-3">
                <Skeleton className="h-10 w-10 shrink-0 rounded-full" />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-3 w-40 max-w-full" />
                </div>
                <Skeleton className="h-5 w-14 shrink-0 rounded-md" />
              </div>
              <div className="mt-3 flex gap-2">
                <Skeleton className="h-11 flex-1" />
                <Skeleton className="h-11 flex-1" />
              </div>
            </li>
          ))}
        </ul>
        <div className="hidden w-full overflow-x-auto rounded-xl border shadow-sm sm:block">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="w-[40%] px-6 py-4 text-left font-semibold text-muted-foreground">Username</th>
                <th className="w-[20%] px-6 py-4 text-left font-semibold text-muted-foreground">Role</th>
                <th className="w-[20%] px-6 py-4 text-left font-semibold text-muted-foreground">Added</th>
                <th className="w-[20%] px-6 py-4">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {Array.from({ length: 3 }).map((_, i) => (
                <tr key={i} className="bg-background">
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-3">
                      <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
                      <Skeleton className="h-4 w-24" />
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <Skeleton className="h-5 w-16 rounded-md" />
                  </td>
                  <td className="px-6 py-4">
                    <Skeleton className="h-4 w-24" />
                  </td>
                  <td className="px-6 py-4">
                    <div className="flex items-center justify-end gap-1">
                      {[0, 1].map((j) => (
                        <div key={j} className="flex size-9 items-center justify-center">
                          <Skeleton className="size-4 rounded" />
                        </div>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </PageShell>
  );
}
