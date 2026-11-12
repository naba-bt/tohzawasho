import { getPaymentHistory } from "@/lib/actions/payment/actions";
import { Payment } from "@/lib/types/order";
import { Receipt } from "lucide-react";
import { redirect } from "next/navigation";
import TransactionsTable from "@/components/order/TransactionsTable";
import {
  TRANSACTIONS_PAGE_SIZE,
  parseTransactionsQuery,
  transactionsQueryString,
} from "@/lib/utils/transactions-query";

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Filters, sort and page come from the URL; only the page being viewed is loaded.
  const query = parseTransactionsQuery(await searchParams);
  const result = await getPaymentHistory({
    page: query.page,
    pageSize: TRANSACTIONS_PAGE_SIZE,
    search: query.search,
    bank: query.bank,
    date: query.date,
    sortDir: query.sortDir,
  });
  const payments: Payment[] = result.success ? (result.payments ?? []) : [];

  // A page past the end (rows deleted, or a stale link) goes back to the last page.
  if (result.success && query.page > 1 && payments.length === 0) {
    const lastPage = Math.max(
      1,
      Math.ceil((result.total ?? 0) / TRANSACTIONS_PAGE_SIZE),
    );
    const qs = transactionsQueryString({ ...query, page: lastPage });
    redirect(`/owner-dashboard/transactions${qs ? `?${qs}` : ""}`);
  }

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-3xl font-bold tracking-tight">
            Transaction History
          </h1>
          <p className="text-muted-foreground">
            All recorded payments for your business
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 h-9 rounded-md bg-primary/10 border border-primary/20 px-3 text-sm font-medium text-primary shrink-0">
          <Receipt className="h-3.5 w-3.5" />
          {result.allTotal ?? 0}{" "}
          {result.allTotal !== 1 ? "transactions" : "transaction"}
        </div>
      </div>

      {/* Error state */}
      {!result.success && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          Failed to load transactions: {result.error}
        </div>
      )}

      {/* Empty state — no payments at all */}
      {result.success && (result.allTotal ?? 0) === 0 && (
        <div className="flex flex-col items-center justify-center rounded-xl border py-20 text-center">
          <Receipt className="h-12 w-12 text-muted-foreground/40 mb-4" />
          <p className="text-muted-foreground font-medium">
            No transactions yet
          </p>
          <p className="text-sm text-muted-foreground/70 mt-1">
            Payments will appear here once orders are marked as paid.
          </p>
        </div>
      )}

      {/* Table with search/filter/sort, driven by the URL */}
      {result.success && (result.allTotal ?? 0) > 0 && (
        <TransactionsTable
          payments={payments}
          total={result.total ?? 0}
          allTotal={result.allTotal ?? 0}
          filteredAmount={result.filteredAmount}
          query={query}
        />
      )}
    </div>
  );
}
