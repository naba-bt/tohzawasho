import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

// The Transactions page while it loads, laid out like the loaded page (TransactionsTable.tsx): the header and its count,
// the four filters, the total received, then a card per payment on a phone and, from sm up, the same table with the same
// columns (the filter names and column headings are real text: they never change), and the page numbers under it.
const COLUMNS = ["Date", "Type", "Method or table", "Payers or reason"];

function Filter({ label, width }: { label: string; width: string }) {
  return (
    <div className={`w-full ${width}`}>
      <p className="mb-1 text-xs font-medium text-muted-foreground">{label}</p>
      <Skeleton className="h-11 w-full rounded-md md:h-9" />
    </div>
  );
}

export default function Loading() {
  return (
    <PageShell animate={false}>
      <PageHeader
        rise={false}
        title="Transactions"
        description="Every payment and write-off for your restaurant, newest first."
        actions={<Skeleton className="h-4 w-28" />}
      />
      <div aria-busy="true" className="space-y-4">
        <div className="flex flex-col flex-wrap gap-3 sm:flex-row sm:items-end">
          <Filter label="Search" width="sm:w-72" />
          <Filter label="Date" width="sm:w-44" />
          <Filter label="Method" width="sm:w-44" />
          <Filter label="Type" width="sm:w-40" />
        </div>
        <Skeleton className="h-4 w-44" />

        <ul className="space-y-3 sm:hidden">
          {Array.from({ length: 3 }, (_, i) => (
            <li key={i} className="rounded-xl border bg-background p-4 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-2">
                  <Skeleton className="h-3 w-32" />
                  <Skeleton className="h-6 w-24" />
                  <Skeleton className="h-3 w-28" />
                </div>
                <Skeleton className="h-5 w-14 rounded-full" />
              </div>
              <div className="mt-3 flex gap-2">
                <Skeleton className="h-11 flex-1" />
                <Skeleton className="h-11 flex-1" />
              </div>
            </li>
          ))}
        </ul>

        <div className="hidden overflow-hidden rounded-xl border shadow-sm sm:block">
          <div className="max-h-[60vh] overflow-hidden">
            <table className="w-full min-w-[860px] table-fixed text-sm">
              <thead className="bg-muted/80">
                <tr className="border-b">
                  {COLUMNS.map((c) => (
                    <th key={c} className="h-10 w-1/6 px-2 text-left font-medium text-foreground">
                      {c}
                    </th>
                  ))}
                  <th className="h-10 w-1/6 px-2 text-right font-medium text-foreground">Amount</th>
                  <th className="h-10 w-[220px] px-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: 10 }, (_, i) => (
                  <tr key={i} className="border-b last:border-0">
                    <td className="p-2 py-4">
                      <Skeleton className="h-3.5 w-32" />
                    </td>
                    <td className="p-2">
                      <Skeleton className="h-5 w-14 rounded-full" />
                    </td>
                    <td className="p-2">
                      <Skeleton className="h-5 w-16 rounded-full" />
                    </td>
                    <td className="p-2">
                      <Skeleton className="h-4 w-20" />
                    </td>
                    <td className="p-2">
                      <Skeleton className="ml-auto h-4 w-20" />
                    </td>
                    <td className="p-2">
                      <div className="flex items-center justify-end gap-2">
                        <Skeleton className="h-9 w-24" />
                        <Skeleton className="h-9 w-20" />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <Skeleton className="h-4 w-48" />
          <div className="flex gap-2">
            <Skeleton className="h-9 w-20" />
            <Skeleton className="h-9 w-9" />
            <Skeleton className="h-9 w-9" />
            <Skeleton className="h-9 w-16" />
          </div>
        </div>
        <span className="sr-only" role="status">
          Loading transactions
        </span>
      </div>
    </PageShell>
  );
}
