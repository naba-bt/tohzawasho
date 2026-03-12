"use client";

import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/shadcn-button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { updatePayment } from "@/lib/actions/payment/actions";
import { BANK_OPTIONS, BankName, Payment } from "@/lib/types/order";
import {
  ArrowDown,
  ArrowUp,
  CalendarIcon,
  Check,
  Pencil,
  Search,
  X,
  XIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

type SortDir = "desc" | "asc";

interface EditState {
  phone_number: string;
  journal_number: string;
  bank_name: BankName;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleString("en-BT", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

/** Returns "YYYY-MM-DD" in local time for comparison with a date input value */
function toLocalDateStr(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

interface Props {
  payments: Payment[];
}

export default function TransactionsTable({ payments }: Props) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [bankFilter, setBankFilter] = useState<BankName | "all">("all");
  const [dateFilter, setDateFilter] = useState("");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [page, setPage] = useState(1);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editState, setEditState] = useState<EditState | null>(null);
  const [saving, setSaving] = useState(false);
  const PAGE_SIZE = 10;

  const handleEdit = (payment: Payment) => {
    setEditingId(payment.id);
    setEditState({
      phone_number: payment.phone_number,
      journal_number: payment.journal_number || "",
      bank_name: payment.bank_name,
    });
  };

  const handleCancel = () => {
    setEditingId(null);
    setEditState(null);
  };

  const handleSave = async (paymentId: string) => {
    if (!editState) return;

    setSaving(true);
    try {
      const result = await updatePayment(paymentId, {
        phone_number: editState.phone_number,
        journal_number:
          editState.bank_name === "Cash" ? "" : editState.journal_number,
        bank_name: editState.bank_name,
      });

      if (result.success) {
        setEditingId(null);
        setEditState(null);
        router.refresh();
      } else {
        alert(result.error || "Failed to update payment");
      }
    } catch (error) {
      console.error("Error updating payment:", error);
      alert("Failed to update payment");
    } finally {
      setSaving(false);
    }
  };

  const filtered = useMemo(() => {
    let list = payments;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(
        (p) =>
          p.journal_number?.toLowerCase().includes(q) ||
          p.phone_number.toLowerCase().includes(q),
      );
    }
    if (bankFilter !== "all") {
      list = list.filter((p) => p.bank_name === bankFilter);
    }
    if (dateFilter) {
      list = list.filter((p) => toLocalDateStr(p.created_at) === dateFilter);
    }
    return [...list].sort((a, b) => {
      const diff =
        new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      return sortDir === "desc" ? -diff : diff;
    });
  }, [payments, search, bankFilter, dateFilter, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginated = filtered.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE,
  );

  const SortIcon = sortDir === "desc" ? ArrowDown : ArrowUp;
  const isFiltered = search || bankFilter !== "all" || dateFilter;

  const resetPage = () => setPage(1);

  return (
    <div className="space-y-4">
      {/* Filters row */}
      <div className="flex flex-col sm:flex-row gap-3 flex-wrap">
        {/* Search: journal no. or phone */}
        <div className="relative w-full sm:w-56">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            placeholder="Journal no. or phone…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              resetPage();
            }}
            className="pl-9 pr-9"
          />
          {search && (
            <button
              onClick={() => {
                setSearch("");
                resetPage();
              }}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Date filter */}
        <div className="flex items-center gap-1">
          <div className="relative">
            <CalendarIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
            <Input
              type="date"
              value={dateFilter}
              onChange={(e) => {
                setDateFilter(e.target.value);
                resetPage();
              }}
              className="pl-9 w-44"
            />
          </div>
          {dateFilter && (
            <button
              onClick={() => {
                setDateFilter("");
                resetPage();
              }}
              className="text-muted-foreground hover:text-foreground p-1 rounded hover:bg-accent"
              aria-label="Clear date"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Bank / method filter */}
        <Select
          value={bankFilter}
          onValueChange={(v) => {
            setBankFilter(v as BankName | "all");
            resetPage();
          }}
        >
          <SelectTrigger className="w-full sm:w-44">
            <SelectValue placeholder="All methods" />
          </SelectTrigger>
          <SelectContent className="bg-white">
            <SelectItem value="all">All methods</SelectItem>
            {BANK_OPTIONS.map((b) => (
              <SelectItem key={b} value={b}>
                {b}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {isFiltered && (
        <p className="text-sm text-muted-foreground">
          Showing {filtered.length} of {payments.length} transactions &middot;{" "}
          <span className="font-medium text-foreground">
            Nu.{" "}
            {filtered
              .reduce((sum, p) => sum + (p.order?.total ?? 0), 0)
              .toFixed(2)}
          </span>
        </p>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-xl border py-12 text-center text-muted-foreground text-sm">
          No transactions match your filters.
        </div>
      ) : (
        <>
          {/* Scrollable table */}
          <div className="rounded-xl border shadow-sm overflow-hidden">
            <div className="overflow-x-auto overflow-y-auto max-h-[60vh]">
              <Table className="min-w-[520px]">
                <TableHeader className="sticky top-0 z-10 bg-muted/80 backdrop-blur">
                  <TableRow>
                    <TableHead
                      className="cursor-pointer select-none whitespace-nowrap"
                      onClick={() => {
                        setSortDir((d) => (d === "desc" ? "asc" : "desc"));
                        resetPage();
                      }}
                    >
                      <span className="inline-flex items-center gap-1">
                        Date
                        <SortIcon className="h-3.5 w-3.5 text-muted-foreground" />
                      </span>
                    </TableHead>
                    <TableHead>Phone</TableHead>
                    <TableHead>Method</TableHead>
                    <TableHead>Journal No.</TableHead>
                    <TableHead className="text-right w-px whitespace-nowrap">
                      Amount
                    </TableHead>
                    <TableHead className="w-px">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginated.map((p) => {
                    const isEditing = editingId === p.id;

                    return (
                      <TableRow key={p.id}>
                        <TableCell className="text-muted-foreground whitespace-nowrap text-xs">
                          {formatDate(p.created_at)}
                        </TableCell>
                        <TableCell className="font-medium whitespace-nowrap">
                          {isEditing ? (
                            <Input
                              value={editState?.phone_number || ""}
                              onChange={(e) =>
                                setEditState((prev) => ({
                                  ...prev!,
                                  phone_number: e.target.value,
                                }))
                              }
                              className="h-8 w-full min-w-[120px]"
                              placeholder="Phone number"
                            />
                          ) : (
                            p.phone_number
                          )}
                        </TableCell>
                        <TableCell>
                          {isEditing ? (
                            <Select
                              value={editState?.bank_name || p.bank_name}
                              onValueChange={(value) =>
                                setEditState((prev) => ({
                                  ...prev!,
                                  bank_name: value as BankName,
                                  // Clear journal number if Cash is selected
                                  journal_number:
                                    value === "Cash"
                                      ? ""
                                      : prev!.journal_number,
                                }))
                              }
                            >
                              <SelectTrigger className="h-8 w-full min-w-[120px]">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent className="bg-white">
                                {BANK_OPTIONS.map((b) => (
                                  <SelectItem key={b} value={b}>
                                    {b}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-primary/10 text-primary whitespace-nowrap">
                              {p.bank_name}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {isEditing ? (
                            editState?.bank_name === "Cash" ? (
                              <span className="text-muted-foreground/50 text-xs">
                                Not required
                              </span>
                            ) : (
                              <Input
                                value={editState?.journal_number || ""}
                                onChange={(e) =>
                                  setEditState((prev) => ({
                                    ...prev!,
                                    journal_number: e.target.value,
                                  }))
                                }
                                className="h-8 w-full min-w-[120px] font-mono text-xs"
                                placeholder="Journal number"
                              />
                            )
                          ) : p.journal_number ? (
                            p.journal_number
                          ) : (
                            <span className="text-muted-foreground/50">—</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums whitespace-nowrap">
                          {p.order?.total != null ? (
                            <>Nu. {p.order.total.toFixed(2)}</>
                          ) : (
                            <span className="text-muted-foreground/50">—</span>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {isEditing ? (
                            <div className="flex items-center gap-1">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => handleSave(p.id)}
                                disabled={saving}
                                className="h-7 w-7 p-0 text-green-600 hover:text-green-700 hover:bg-green-50"
                              >
                                <Check className="h-4 w-4" />
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={handleCancel}
                                disabled={saving}
                                className="h-7 w-7 p-0 text-red-600 hover:text-red-700 hover:bg-red-50"
                              >
                                <XIcon className="h-4 w-4" />
                              </Button>
                            </div>
                          ) : (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleEdit(p)}
                              className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">
                Page {safePage} of {totalPages} &middot; {filtered.length}{" "}
                results
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={safePage === 1}
                  className="h-8 px-3"
                >
                  Previous
                </Button>
                {Array.from({ length: totalPages }, (_, i) => i + 1)
                  .filter(
                    (n) =>
                      n === 1 ||
                      n === totalPages ||
                      Math.abs(n - safePage) <= 1,
                  )
                  .reduce<(number | "...")[]>((acc, n, idx, arr) => {
                    if (idx > 0 && n - (arr[idx - 1] as number) > 1)
                      acc.push("...");
                    acc.push(n);
                    return acc;
                  }, [])
                  .map((item, idx) =>
                    item === "..." ? (
                      <span
                        key={`ellipsis-${idx}`}
                        className="px-1 text-muted-foreground"
                      >
                        …
                      </span>
                    ) : (
                      <Button
                        key={item}
                        variant={safePage === item ? "default" : "outline"}
                        size="sm"
                        onClick={() => setPage(item as number)}
                        className="h-8 w-8 p-0"
                      >
                        {item}
                      </Button>
                    ),
                  )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safePage === totalPages}
                  className="h-8 px-3"
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
