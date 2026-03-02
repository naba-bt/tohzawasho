import { getPaymentHistory } from "@/lib/actions/payment/actions";
import { Payment } from "@/lib/types/order";
import { Receipt } from "lucide-react";
import TransactionsTable from "@/components/order/TransactionsTable";

export default async function TransactionsPage() {
  const result = await getPaymentHistory({ page: 1, pageSize: 500 });
  const payments: Payment[] = result.success ? (result.payments ?? []) : [];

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
          {result.total ?? 0}{" "}
          {result.total !== 1 ? "transactions" : "transaction"}
        </div>
      </div>

      {/* Error state */}
      {!result.success && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          Failed to load transactions: {result.error}
        </div>
      )}

      {/* Empty state — no payments at all */}
      {result.success && payments.length === 0 && (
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

      {/* Table */}
      {/* Table with search/filter/sort */}
      {result.success && payments.length > 0 && (
        <TransactionsTable payments={payments} />
      )}
    </div>
  );
}
