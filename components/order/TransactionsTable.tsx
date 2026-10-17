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
import { updatePaymentParticipant } from "@/lib/actions/payment/actions";
import {
  BANK_OPTIONS,
  BankName,
  Payment,
  PaymentParticipant,
} from "@/lib/types/order";
import {
  ArrowDown,
  ArrowUp,
  CalendarIcon,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pencil,
  Printer,
  Search,
  X,
  XIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";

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

function titleCase(value: string) {
  return value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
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
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const PAGE_SIZE = 10;

  const getParticipants = (payment: Payment) => payment.participants || [];

  const getMethodSummary = (payment: Payment) => {
    const participants = getParticipants(payment);
    if (participants.length === 0) {
      return payment.bank_name || "Unknown";
    }
    const methods = new Set(participants.map((p) => p.bank_name));
    if (methods.size === 1) return participants[0].bank_name;
    return "Mixed";
  };

  const getSplitSummary = (payment: Payment) => {
    // Legacy rows may not have payment_mode populated yet. Treat as Pay All.
    if (payment.payment_mode !== "split_bill") return "Pay All";
    if (payment.split_strategy === "equal") return "Split: Equal";
    if (payment.split_strategy === "percentage") return "Split: Percentage";
    if (payment.split_strategy === "by_item") return "Split: By Item";
    return "Split";
  };

  const getDetailHeader = (payment: Payment) => {
    if (payment.payment_mode !== "split_bill") {
      return {
        title: "Single Payment",
        subtitle: "One person paid the full order amount",
      };
    }

    return {
      title: "Split Bill",
      subtitle: `${titleCase(payment.split_strategy || "equal")} strategy`,
    };
  };

  const handleEdit = (participant: PaymentParticipant) => {
    setEditingId(participant.participant_id);
    setEditState({
      phone_number: participant.phone_number,
      journal_number: participant.journal_number || "",
      bank_name: participant.bank_name,
    });
  };

  const handleCancel = () => {
    setEditingId(null);
    setEditState(null);
  };

  const handleSave = async (paymentId: string, participantId: string) => {
    if (!editState) return;
    if (!editState.phone_number.trim()) {
      toast.error("Phone number is required");
      return;
    }
    if (editState.bank_name !== "Cash" && !editState.journal_number.trim()) {
      toast.error("Journal number is required for non-cash methods");
      return;
    }

    setSaving(true);
    try {
      const result = await updatePaymentParticipant(paymentId, participantId, {
        phone_number: editState.phone_number.trim(),
        journal_number:
          editState.bank_name === "Cash" ? "" : editState.journal_number,
        bank_name: editState.bank_name,
      });

      if (result.success) {
        setEditingId(null);
        setEditState(null);
        toast.success("Transaction updated successfully");
        router.refresh();
      } else {
        toast.error(result.error || "Failed to update transaction");
      }
    } catch (error) {
      console.error("Error updating payment:", error);
      toast.error("Failed to update transaction");
    } finally {
      setSaving(false);
    }
  };

  const openReceipt = (paymentId: string) => {
    const returnTo = encodeURIComponent("/owner-dashboard/transactions");
    router.push(`/receipt/${paymentId}?returnTo=${returnTo}`);
  };

  const filtered = useMemo(() => {
    let list = payments;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(
        (p) =>
          p.journal_number?.toLowerCase().includes(q) ||
          p.phone_number?.toLowerCase().includes(q) ||
          getParticipants(p).some(
            (participant) =>
              participant.phone_number.toLowerCase().includes(q) ||
              participant.journal_number?.toLowerCase().includes(q),
          ),
      );
    }
    if (bankFilter !== "all") {
      list = list.filter((p) =>
        getParticipants(p).some(
          (participant) => participant.bank_name === bankFilter,
        ),
      );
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

  useEffect(() => {
    if (!expandedId) return;
    const target = document.getElementById(`payment-details-${expandedId}`);
    if (!target) return;

    // Scroll opened details into view so users immediately see expanded content.
    target.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [expandedId]);

  const resetPage = () => setPage(1);

  return (
    <div className="space-y-4">
      {/* Filters row */}
      <div className="flex flex-col sm:flex-row gap-3 flex-wrap">
        {/* Search: journal no. or phone */}
        <div className="relative w-full sm:w-56">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            placeholder="Journal no. or phone..."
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
              <Table className="min-w-[860px] table-fixed">
                <TableHeader className="sticky top-0 z-10 bg-muted/80 backdrop-blur">
                  <TableRow>
                    <TableHead
                      className="w-1/6 cursor-pointer select-none whitespace-nowrap"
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
                    <TableHead className="w-1/6">Payment Type</TableHead>
                    <TableHead className="w-1/6">Method</TableHead>
                    <TableHead className="w-1/6">Payers</TableHead>
                    <TableHead className="w-1/6 text-right whitespace-nowrap">
                      Amount
                    </TableHead>
                    <TableHead className="w-[220px] whitespace-nowrap text-right">
                      Actions
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginated.map((p) => {
                    const isExpanded = expandedId === p.id;
                    const participants = getParticipants(p);

                    return (
                      <Fragment key={p.id}>
                        <TableRow
                          key={p.id}
                          className={
                            isExpanded
                              ? "border-l-4 border-l-primary/50"
                              : undefined
                          }
                        >
                          <TableCell className="text-muted-foreground whitespace-nowrap text-xs">
                            {formatDate(p.created_at)}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-blue-50 text-blue-700">
                              {getSplitSummary(p)}
                            </span>
                          </TableCell>
                          <TableCell>
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-primary/10 text-primary whitespace-nowrap">
                              {getMethodSummary(p)}
                            </span>
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                            {participants.length || p.participant_count || 0}{" "}
                            people
                          </TableCell>
                          <TableCell className="text-right font-semibold tabular-nums whitespace-nowrap">
                            {p.total_amount != null ? (
                              <>Nu. {Number(p.total_amount).toFixed(2)}</>
                            ) : p.order?.total != null ? (
                              <>Nu. {p.order.total.toFixed(2)}</>
                            ) : (
                              <span className="text-muted-foreground/50">
                                —
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-right">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => openReceipt(p.id)}
                                className="h-8 px-2"
                              >
                                <Printer className="h-3.5 w-3.5 mr-1" />
                                View Bill
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  setExpandedId((prev) =>
                                    prev === p.id ? null : p.id,
                                  )
                                }
                                className="h-8 px-2 text-muted-foreground hover:text-foreground justify-end"
                              >
                                {isExpanded ? (
                                  <>
                                    <ChevronUp className="h-3.5 w-3.5 mr-1" />{" "}
                                    Hide
                                  </>
                                ) : (
                                  <>
                                    <ChevronDown className="h-3.5 w-3.5 mr-1" />{" "}
                                    Details
                                  </>
                                )}
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>

                        {isExpanded && (
                          <TableRow id={`payment-details-${p.id}`}>
                            <TableCell
                              colSpan={6}
                              className="border-l-4 border-l-primary/50"
                            >
                              <div className="space-y-3 py-2">
                                <div className="rounded-lg bg-background px-4 py-3">
                                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                                    <div>
                                      <h4 className="text-sm font-semibold text-foreground">
                                        {getDetailHeader(p).title}
                                      </h4>
                                      <p className="text-xs text-muted-foreground mt-0.5">
                                        {getDetailHeader(p).subtitle}
                                      </p>
                                    </div>
                                    <div className="flex items-center gap-2 text-xs">
                                      <span className="inline-flex items-center rounded-full bg-blue-50 text-blue-700 px-2.5 py-1 font-medium">
                                        {participants.length ||
                                          p.participant_count ||
                                          0}{" "}
                                        people
                                      </span>
                                      <span className="inline-flex items-center rounded-full bg-emerald-50 text-emerald-700 px-2.5 py-1 font-semibold">
                                        Total: Nu.{" "}
                                        {Number(
                                          p.total_amount ?? p.order?.total ?? 0,
                                        ).toFixed(2)}
                                      </span>
                                    </div>
                                  </div>
                                </div>

                                {participants.length === 0 ? (
                                  <p className="text-sm text-muted-foreground">
                                    No participant details available.
                                  </p>
                                ) : (
                                  <div className="space-y-2">
                                    {participants
                                      .sort(
                                        (a, b) =>
                                          a.person_index - b.person_index,
                                      )
                                      .map((participant) => {
                                        const selectedItems =
                                          participant.selected_items || [];
                                        const isEditing =
                                          editingId ===
                                          participant.participant_id;
                                        return (
                                          <div
                                            key={participant.participant_id}
                                            className="rounded-md border bg-background p-3 shadow-sm"
                                          >
                                            <div className="flex items-center justify-between mb-2">
                                              <p className="text-sm font-medium text-foreground">
                                                Payer {participant.person_index}
                                              </p>
                                              <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
                                                Nu.{" "}
                                                {Number(
                                                  participant.amount,
                                                ).toFixed(2)}
                                              </span>
                                            </div>

                                            <div className="grid grid-cols-1 md:grid-cols-4 gap-2 items-start">
                                              <Input
                                                value={
                                                  isEditing
                                                    ? (editState?.phone_number ??
                                                      "")
                                                    : participant.phone_number
                                                }
                                                disabled={!isEditing}
                                                onChange={(e) =>
                                                  setEditState((prev) => ({
                                                    ...prev!,
                                                    phone_number:
                                                      e.target.value,
                                                  }))
                                                }
                                                placeholder="Phone number"
                                                className="h-8"
                                              />
                                              {isEditing ? (
                                                <Select
                                                  value={
                                                    editState?.bank_name ||
                                                    participant.bank_name
                                                  }
                                                  onValueChange={(value) =>
                                                    setEditState((prev) => ({
                                                      ...prev!,
                                                      bank_name:
                                                        value as BankName,
                                                      journal_number:
                                                        value === "Cash"
                                                          ? ""
                                                          : prev!
                                                              .journal_number,
                                                    }))
                                                  }
                                                >
                                                  <SelectTrigger className="h-8">
                                                    <SelectValue />
                                                  </SelectTrigger>
                                                  <SelectContent className="bg-white">
                                                    {BANK_OPTIONS.map((b) => (
                                                      <SelectItem
                                                        key={b}
                                                        value={b}
                                                      >
                                                        {b}
                                                      </SelectItem>
                                                    ))}
                                                  </SelectContent>
                                                </Select>
                                              ) : (
                                                <div className="h-8 px-3 rounded-md border flex items-center text-sm">
                                                  {participant.bank_name}
                                                </div>
                                              )}

                                              {isEditing &&
                                              editState?.bank_name ===
                                                "Cash" ? (
                                                <div className="h-8 px-3 rounded-md border flex items-center text-xs text-muted-foreground">
                                                  Journal not required
                                                </div>
                                              ) : (
                                                <Input
                                                  value={
                                                    isEditing
                                                      ? (editState?.journal_number ??
                                                        "")
                                                      : (participant.journal_number ??
                                                        "")
                                                  }
                                                  disabled={!isEditing}
                                                  onChange={(e) =>
                                                    setEditState((prev) => ({
                                                      ...prev!,
                                                      journal_number:
                                                        e.target.value,
                                                    }))
                                                  }
                                                  placeholder="Journal number"
                                                  className="h-8"
                                                />
                                              )}

                                              <div className="flex items-center gap-1 justify-end">
                                                {isEditing ? (
                                                  <>
                                                    <Button
                                                      size="sm"
                                                      variant="ghost"
                                                      onClick={() =>
                                                        handleSave(
                                                          p.id,
                                                          participant.participant_id,
                                                        )
                                                      }
                                                      disabled={saving}
                                                      className="h-7 w-7 p-0 text-green-600 hover:text-green-700 hover:bg-green-50"
                                                    >
                                                      {saving ? (
                                                        <Loader2 className="h-4 w-4 animate-spin" />
                                                      ) : (
                                                        <Check className="h-4 w-4" />
                                                      )}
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
                                                  </>
                                                ) : (
                                                  <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    onClick={() =>
                                                      handleEdit(participant)
                                                    }
                                                    className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                                                  >
                                                    <Pencil className="h-3.5 w-3.5" />
                                                  </Button>
                                                )}
                                              </div>
                                            </div>

                                            {participant.percentage != null && (
                                              <p className="text-xs text-muted-foreground mt-1">
                                                {Number(
                                                  participant.percentage,
                                                ).toFixed(2)}
                                                %
                                              </p>
                                            )}

                                            {selectedItems.length > 0 && (
                                              <p className="text-xs text-muted-foreground mt-2">
                                                Items:{" "}
                                                {selectedItems
                                                  .map(
                                                    (item) =>
                                                      `${item.item_name}${item.size_name !== "Regular" ? ` (${item.size_name})` : ""} x${item.quantity}`,
                                                  )
                                                  .join(", ")}
                                              </p>
                                            )}
                                          </div>
                                        );
                                      })}
                                  </div>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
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
