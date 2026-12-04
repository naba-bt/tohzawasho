import { getPaymentHistory } from "@/lib/actions/payment/actions";
import { requirePagePermission } from "@/lib/auth/page-guard";
import type { TransactionEntry } from "@/lib/types/order";
import { Receipt } from "lucide-react";
import { redirect } from "next/navigation";
import TransactionsTable from "@/components/order/TransactionsTable";
import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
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
  await requirePagePermission("payment:history");
  // Filters, sort and page come from the URL; only the page being viewed is loaded.
  const query = parseTransactionsQuery(await searchParams);
  const result = await getPaymentHistory({
    page: query.page,
    pageSize: TRANSACTIONS_PAGE_SIZE,
    search: query.search,
    bank: query.bank,
    date: query.date,
    type: query.type,
    sortDir: query.sortDir,
  });
  const entries: TransactionEntry[] = result.success ? (result.entries ?? []) : [];

  // A page past the end (rows deleted, or a stale link) goes back to the last page.
  if (result.success && query.page > 1 && entries.length === 0) {
    const lastPage = Math.max(
      1,
      Math.ceil((result.total ?? 0) / TRANSACTIONS_PAGE_SIZE),
    );
    const qs = transactionsQueryString({ ...query, page: lastPage });
    redirect(`/owner-dashboard/transactions${qs ? `?${qs}` : ""}`);
  }

  return (
    <PageShell>
      <PageHeader
        title="Transactions"
        description="Every payment and write-off for your restaurant, newest first."
        actions={
          <span className="text-sm text-muted-foreground">
            {result.allTotal ?? 0}{" "}
            {result.allTotal === 1 ? "transaction" : "transactions"}
          </span>
        }
      />

      {/* Error state */}
      {!result.success && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          Could not load transactions: {result.error}
        </div>
      )}

      {/* Empty state: no payments or write-offs at all */}
      {result.success && (result.allTotal ?? 0) === 0 && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed px-4 py-16 text-center">
          <Receipt className="mb-4 h-10 w-10 text-muted-foreground" />
          <h2 className="font-semibold">No transactions yet</h2>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">
            Payments appear here as soon as an order is marked as paid on the
            Orders page. Bills you write off appear here too.
          </p>
        </div>
      )}

      {/* Table with search/filter/sort, driven by the URL */}
      {result.success && (result.allTotal ?? 0) > 0 && (
        <TransactionsTable
          entries={entries}
          total={result.total ?? 0}
          allTotal={result.allTotal ?? 0}
          received={result.received ?? 0}
          writtenOff={result.writtenOff ?? 0}
          query={query}
        />
      )}
    </PageShell>
  );
}
