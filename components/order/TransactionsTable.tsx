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
import { useCan } from "@/components/AuthProvider";
import { updateCombinedPayer, updatePaymentParticipant } from "@/lib/actions/payment/actions";
import {
  BANK_OPTIONS,
  BankName,
  type CombinedPaymentRecord,
  Payment,
  PaymentParticipant,
  type TransactionEntry,
  type WriteOffRecord,
} from "@/lib/types/order";
import { foodSummary } from "@/lib/utils/write-off";
import { APP_TIME_ZONE } from "@/lib/utils/timezone";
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
import { usePathname, useRouter } from "next/navigation";
import { Fragment, useEffect, useId, useState, useTransition } from "react";
import toast from "react-hot-toast";
import {
  TRANSACTIONS_PAGE_SIZE,
  TransactionsQuery,
  TransactionsType,
  transactionsQueryString,
} from "@/lib/utils/transactions-query";

interface EditState {
  phone_number: string;
  journal_number: string;
  bank_name: BankName;
}

// "24 Nov 2026, 7:40 PM"
function formatDate(iso: string) {
  return new Date(iso)
    .toLocaleString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
    .replace(/\b(am|pm)\b/, (m) => m.toUpperCase());
}

// "Nu. 1,250" (paisa only when there are some)
function formatNu(amount: number) {
  return `Nu. ${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

// "Table 4 · since 3:30 PM": the bill's table and when it started, so two bills of one table can be told apart.
function billLabel(w: WriteOffRecord) {
  const since = new Date(w.bill_started_at)
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: APP_TIME_ZONE });
  return w.table_number ? `Table ${w.table_number} · since ${since}` : `Bill since ${since}`;
}

// Why a bill was written off, in the owner's words, or what the screen knows when none were asked for.
function writeOffReason(w: WriteOffRecord) {
  if (w.note) return w.note;
  if (w.reason === "new_party") return "Written off to seat a new group";
  return "No reason recorded";
}

const TYPE_LABELS: Record<TransactionsType, string> = {
  all: "All",
  payments: "Payments",
  takeaway: "Take away",
  written_off: "Write-offs",
};

function peopleLabel(count: number) {
  return count === 1 ? "1 person" : `${count} people`;
}

function titleCase(value: string) {
  return value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

interface Props {
  /** The rows of the page being viewed: payments (a combined payment is one row), and write-offs. */
  entries: TransactionEntry[];
  /** Rows matching the filters, across all pages. */
  total: number;
  /** Every row, ignoring the filters. */
  allTotal: number;
  /** What the matching payments brought in. */
  received: number;
  /** What the matching write-offs did not bring in (never revenue). */
  writtenOff: number;
  /** Filters, sort and page; they come from the URL. */
  query: TransactionsQuery;
}

export default function TransactionsTable({
  entries,
  total,
  allTotal,
  received,
  writtenOff,
  query,
}: Props) {
  const router = useRouter();
  const pathname = usePathname();
  // Correcting a payment already taken is for the owner and restaurant admins; a waiter who may see this page may not edit it.
  const canCorrect = useCan("payment:correct");
  const [isPending, startTransition] = useTransition();
  const [searchInput, setSearchInput] = useState(query.search);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editState, setEditState] = useState<EditState | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const searchId = useId();
  const dateId = useId();
  const methodId = useId();
  const typeId = useId();

  // Filters, sort and page live in the URL; the server loads just that page.
  const navigate = (next: Partial<TransactionsQuery>) => {
    const qs = transactionsQueryString({ ...query, page: 1, ...next });
    startTransition(() => {
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    });
  };

  // Search as the user types, but only ask the server once they pause.
  useEffect(() => {
    const term = searchInput.trim();
    if (term === query.search) return;
    const timer = setTimeout(() => navigate({ search: term }), 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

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
    if (payment.payment_mode !== "split_bill") return "Pay all";
    if (payment.split_strategy === "equal") return "Split: equal";
    if (payment.split_strategy === "percentage") return "Split: percentage";
    if (payment.split_strategy === "by_item") return "Split: by item";
    return "Split";
  };

  const getDetailHeader = (payment: Payment) => {
    if (payment.payment_mode !== "split_bill") {
      return {
        title: "Single payment",
        subtitle: "One person paid the full order amount",
      };
    }

    return {
      title: "Split bill",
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
    if (editState.bank_name !== "Cash" && !editState.phone_number.trim()) {
      toast.error("Phone number is required for non-cash methods");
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
        toast.success("Transaction updated");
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

  // The payer of a combined payment is edited ONCE, for the whole payment: the server changes the group and every table's
  // payment together, or none (never an amount). The key is the group's id, so only one thing is edited at a time.
  const handleEditGroup = (g: CombinedPaymentRecord) => {
    const payer = g.participants[0];
    if (!payer) return;
    setEditingId(g.id);
    setEditState({
      phone_number: payer.phone_number,
      journal_number: payer.journal_number || "",
      bank_name: payer.bank_name,
    });
  };

  const handleSaveGroup = async (groupId: string) => {
    if (!editState) return;
    if (editState.bank_name !== "Cash" && !editState.phone_number.trim()) {
      toast.error("Phone number is required for non-cash methods");
      return;
    }
    if (editState.bank_name !== "Cash" && !editState.journal_number.trim()) {
      toast.error("Journal number is required for non-cash methods");
      return;
    }
    setSaving(true);
    try {
      const result = await updateCombinedPayer(groupId, {
        phone_number: editState.phone_number.trim(),
        journal_number: editState.bank_name === "Cash" ? "" : editState.journal_number,
        bank_name: editState.bank_name,
      });
      if (result.success) {
        setEditingId(null);
        setEditState(null);
        toast.success("Transaction updated");
        router.refresh();
      } else {
        toast.error(result.error || "Failed to update transaction");
      }
    } catch (error) {
      console.error("Error updating the combined payment:", error);
      toast.error("Failed to update transaction");
    } finally {
      setSaving(false);
    }
  };

  const amountOf = (p: Payment): number | null =>
    p.total_amount != null
      ? Number(p.total_amount)
      : p.order?.total != null
        ? Number(p.order.total)
        : null;

  const toggleExpanded = (id: string) =>
    setExpandedId((prev) => (prev === id ? null : id));

  const openReceipt = (paymentId: string) => {
    const returnTo = encodeURIComponent("/owner-dashboard/transactions");
    router.push(`/receipt/${paymentId}?returnTo=${returnTo}`);
  };

  const totalPages = Math.max(1, Math.ceil(total / TRANSACTIONS_PAGE_SIZE));
  const safePage = Math.min(query.page, totalPages);
  const paginated = entries;

  const SortIcon = query.sortDir === "desc" ? ArrowDown : ArrowUp;
  const isFiltered = !!(query.search || query.bank !== "all" || query.date || query.type !== "all");

  useEffect(() => {
    if (!expandedId) return;
    // The phone card list and the table both render the details; scroll to whichever is visible.
    const target = [
      document.getElementById(`payment-details-card-${expandedId}`),
      document.getElementById(`payment-details-${expandedId}`),
    ].find((el) => el && el.offsetParent !== null);
    if (!target) return;

    // Scroll opened details into view so users immediately see expanded content.
    target.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [expandedId]);

  const renderDetails = (p: Payment) => {
    const participants = getParticipants(p);
    return (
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
                {peopleLabel(participants.length || p.participant_count || 0)}
              </span>
              <span className="inline-flex items-center rounded-full bg-emerald-50 text-emerald-700 px-2.5 py-1 font-semibold">
                Total: {formatNu(amountOf(p) ?? 0)}
              </span>
            </div>
          </div>
        </div>

        {participants.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No payer details were recorded.
          </p>
        ) : (
          <div className="space-y-2">
            {[...participants]
              .sort((a, b) => a.person_index - b.person_index)
              .map((participant) => {
                const selectedItems = participant.selected_items || [];
                const isEditing = editingId === participant.participant_id;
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
                        {formatNu(Number(participant.amount))}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-4 gap-2 items-start">
                      <Input
                        value={
                          isEditing
                            ? (editState?.phone_number ?? "")
                            : participant.phone_number
                        }
                        disabled={!isEditing}
                        onChange={(e) =>
                          setEditState((prev) => ({
                            ...prev!,
                            phone_number: e.target.value,
                          }))
                        }
                        placeholder="Phone number"
                        aria-label={`Phone number, payer ${participant.person_index}`}
                        className="h-11 md:h-8 coarse:h-11"
                      />
                      {isEditing ? (
                        <Select
                          value={editState?.bank_name || participant.bank_name}
                          onValueChange={(value) =>
                            setEditState((prev) => ({
                              ...prev!,
                              bank_name: value as BankName,
                              journal_number:
                                value === "Cash" ? "" : prev!.journal_number,
                            }))
                          }
                        >
                          <SelectTrigger
                            className="h-11 md:h-8 coarse:h-11"
                            aria-label={`Method, payer ${participant.person_index}`}
                          >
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
                        <div className="h-11 md:h-8 px-3 rounded-md border flex items-center text-sm coarse:h-11">
                          {participant.bank_name}
                        </div>
                      )}

                      {isEditing && editState?.bank_name === "Cash" ? (
                        <div className="h-11 md:h-8 px-3 rounded-md border flex items-center text-xs text-muted-foreground coarse:h-11">
                          Journal not required
                        </div>
                      ) : (
                        <Input
                          value={
                            isEditing
                              ? (editState?.journal_number ?? "")
                              : (participant.journal_number ?? "")
                          }
                          disabled={!isEditing}
                          onChange={(e) =>
                            setEditState((prev) => ({
                              ...prev!,
                              journal_number: e.target.value,
                            }))
                          }
                          placeholder="Journal number"
                          aria-label={`Journal number, payer ${participant.person_index}`}
                          className="h-11 md:h-8 coarse:h-11"
                        />
                      )}

                      <div className="flex items-center gap-1 justify-end">
                        {isEditing ? (
                          <>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                handleSave(p.id, participant.participant_id)
                              }
                              disabled={saving}
                              aria-label="Save changes"
                              className="h-11 w-11 p-0 md:h-8 md:w-8 text-green-700 hover:text-green-800 hover:bg-green-50 coarse:h-11 coarse:w-11"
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
                              aria-label="Cancel editing"
                              className="h-11 w-11 p-0 md:h-8 md:w-8 text-red-600 hover:text-red-700 hover:bg-red-50 coarse:h-11 coarse:w-11"
                            >
                              <XIcon className="h-4 w-4" />
                            </Button>
                          </>
                        ) : canCorrect ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => handleEdit(participant)}
                            aria-label={`Edit payer ${participant.person_index}`}
                            className="h-11 w-11 p-0 md:h-8 md:w-8 text-muted-foreground hover:text-foreground coarse:h-11 coarse:w-11"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {participant.percentage != null && (
                      <p className="text-xs text-muted-foreground mt-1">
                        {Number(participant.percentage).toFixed(2)}%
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
    );
  };

  // A write-off's details: who, why, and the dishes that were on the bill. No guest is ever named here.
  const renderWriteOffDetails = (w: WriteOffRecord) => {
    const dishes = w.dishes ? foodSummary(w.dishes) : "";
    return (
      <div className="space-y-3 py-2">
        <div className="rounded-lg bg-background px-4 py-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h4 className="text-sm font-semibold text-foreground">Written off</h4>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {w.written_off_by ? `By ${w.written_off_by}` : "Nobody recorded"} &middot; {formatDate(w.written_off_at)}
              </p>
            </div>
            <span className="inline-flex items-center self-start rounded-full bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 sm:self-auto">
              Not received: {formatNu(w.amount)}
            </span>
          </div>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 px-1 text-sm">
          <dt className="text-muted-foreground">Reason</dt>
          <dd className="text-foreground">{writeOffReason(w)}</dd>
          <dt className="text-muted-foreground">Bill</dt>
          <dd className="text-foreground">{billLabel(w)}</dd>
          {dishes && (
            <>
              <dt className="text-muted-foreground">Dishes</dt>
              <dd className="text-foreground">{dishes}</dd>
            </>
          )}
        </dl>
      </div>
    );
  };

  const writtenOffBadge = (
    <span className="inline-flex items-center whitespace-nowrap rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">
      Written off
    </span>
  );

  const renderWriteOffCard = (w: WriteOffRecord) => {
    const isExpanded = expandedId === w.id;
    return (
      <li
        key={w.id}
        className={`rounded-xl border bg-background p-4 shadow-sm ${isExpanded ? "border-l-4 border-l-red-300" : ""}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{formatDate(w.written_off_at)}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-red-700">{formatNu(w.amount)}</p>
            <p className="text-xs text-muted-foreground">not received</p>
          </div>
          {writtenOffBadge}
        </div>
        <p className="mt-1 truncate text-xs text-muted-foreground" title={writeOffReason(w)}>
          {w.table_number ? `Table ${w.table_number}` : "No table"} &middot; {writeOffReason(w)}
        </p>
        <div className="mt-3 flex gap-2">
          <Button
            variant="ghost"
            className="h-11 flex-1 text-muted-foreground hover:text-foreground"
            onClick={() => toggleExpanded(w.id)}
            aria-expanded={isExpanded}
            aria-controls={`payment-details-card-${w.id}`}
          >
            {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            {isExpanded ? "Hide details" : "Details"}
          </Button>
        </div>
        {isExpanded && (
          <div id={`payment-details-card-${w.id}`} className="mt-3 border-t pt-3">
            {renderWriteOffDetails(w)}
          </div>
        )}
      </li>
    );
  };

  const renderWriteOffRows = (w: WriteOffRecord) => {
    const isExpanded = expandedId === w.id;
    return (
      <Fragment key={w.id}>
        <TableRow className={isExpanded ? "border-l-4 border-l-red-300" : undefined}>
          <TableCell className="text-muted-foreground whitespace-nowrap text-xs">{formatDate(w.written_off_at)}</TableCell>
          <TableCell className="whitespace-nowrap">{writtenOffBadge}</TableCell>
          <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
            {w.table_number ? `Table ${w.table_number}` : "No table"}
          </TableCell>
          <TableCell className="truncate text-sm text-muted-foreground max-xl:max-w-[8rem]" title={writeOffReason(w)}>
            {writeOffReason(w)}
          </TableCell>
          <TableCell className="text-right whitespace-nowrap">
            <span className="font-semibold tabular-nums text-red-700">{formatNu(w.amount)}</span>
            <span className="block text-xs text-muted-foreground">not received</span>
          </TableCell>
          <TableCell className="whitespace-nowrap text-right max-xl:sticky max-xl:right-0 max-xl:bg-background max-xl:shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.12)]">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => toggleExpanded(w.id)}
              aria-expanded={isExpanded}
              aria-controls={`payment-details-${w.id}`}
              className="h-8 px-2 text-muted-foreground hover:text-foreground justify-end"
            >
              {isExpanded ? (
                <>
                  <ChevronUp className="h-3.5 w-3.5 mr-1" /> <span className="max-xl:sr-only">Hide</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3.5 w-3.5 mr-1" /> <span className="max-xl:sr-only">Details</span>
                </>
              )}
            </Button>
          </TableCell>
        </TableRow>
        {isExpanded && (
          <TableRow id={`payment-details-${w.id}`}>
            <TableCell colSpan={6} className="border-l-4 border-l-red-300">
              {renderWriteOffDetails(w)}
            </TableCell>
          </TableRow>
        )}
      </Fragment>
    );
  };

  // ---- Several tables paid together: one entry, with each table's share inside. Not edited row by row (the payer
  // details belong to the whole payment, and are edited once for all of it).
  const combinedMethod = (g: CombinedPaymentRecord) => {
    const methods = new Set(g.participants.map((p) => p.bank_name));
    if (methods.size === 1) return g.participants[0].bank_name;
    if (methods.size > 1) return "Mixed";
    return g.bank_name || "Unknown";
  };

  const combinedTablesLabel = (g: CombinedPaymentRecord) =>
    `Tables ${g.tables.map((t) => t.table_number ?? "?").join(", ")}`;

  const combinedBadge = (g: CombinedPaymentRecord) => (
    <span className="inline-flex items-center whitespace-nowrap rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">
      Combined: {g.tables.length} tables
    </span>
  );

  const renderCombinedDetails = (g: CombinedPaymentRecord) => (
    <div className="space-y-3 py-2">
      <div className="rounded-lg bg-background px-4 py-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h4 className="text-sm font-semibold text-foreground">Several tables paid together</h4>
            <p className="mt-0.5 text-xs text-muted-foreground">
              One payment, {combinedMethod(g)} &middot; {formatDate(g.created_at)}
            </p>
          </div>
          <span className="inline-flex items-center self-start rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary-ink sm:self-auto">
            Received: {formatNu(g.total_amount)}
          </span>
        </div>
      </div>
      <ul className="divide-y rounded-lg border bg-background text-sm">
        {g.tables.map((t) => (
          <li key={t.payment_id} className="flex items-center justify-between gap-3 px-4 py-2">
            <span className="font-medium">Table {t.table_number ?? "?"}</span>
            <span className="text-right tabular-nums">
              {t.discount > 0 && (
                <span className="mr-2 text-xs text-muted-foreground">
                  {formatNu(t.subtotal)} less {formatNu(t.discount)}
                </span>
              )}
              {formatNu(t.total)}
            </span>
          </li>
        ))}
      </ul>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 px-1 text-sm">
        <dt className="text-muted-foreground">Item sales</dt>
        <dd className="tabular-nums">{formatNu(g.subtotal)}</dd>
        {g.discount > 0 && (
          <>
            <dt className="text-muted-foreground">Discount</dt>
            <dd className="tabular-nums">-{formatNu(g.discount)}</dd>
          </>
        )}
        <dt className="text-muted-foreground">GST and service charge</dt>
        <dd className="tabular-nums">{formatNu(g.gst + g.service_charge)}</dd>
        <dt className="text-muted-foreground">Received</dt>
        <dd className="font-semibold tabular-nums">{formatNu(g.total_amount)}</dd>
        {g.participants.map((participant) => (
          <Fragment key={participant.participant_id ?? participant.person_index}>
            <dt className="text-muted-foreground">Paid with</dt>
            <dd>
              {participant.bank_name}
              {participant.bank_name !== "Cash" && participant.journal_number ? ` · Ref ${participant.journal_number}` : ""}
            </dd>
          </Fragment>
        ))}
      </dl>
      {g.participants[0] && renderCombinedPayer(g)}
    </div>
  );

  // One payer for the whole payment. Editing it changes every table's payment together.
  const renderCombinedPayer = (g: CombinedPaymentRecord) => {
    const payer = g.participants[0];
    const isEditing = editingId === g.id;
    const bank = isEditing ? (editState?.bank_name ?? payer.bank_name) : payer.bank_name;
    return (
      <div className="rounded-md border bg-background p-3 shadow-sm">
        <div className="mb-2 flex items-center justify-between">
          <p className="text-sm font-medium text-foreground">Payer</p>
          <span className="text-xs text-muted-foreground">One payer for all {g.tables.length} tables</span>
        </div>
        <div className="grid grid-cols-1 items-start gap-2 md:grid-cols-4">
          <Input
            value={isEditing ? (editState?.phone_number ?? "") : payer.phone_number}
            disabled={!isEditing}
            onChange={(e) => setEditState((prev) => ({ ...prev!, phone_number: e.target.value }))}
            placeholder="Phone number"
            aria-label="Phone number, combined payment"
            className="h-11 md:h-8"
          />
          {isEditing ? (
            <Select
              value={bank}
              onValueChange={(value) =>
                setEditState((prev) => ({
                  ...prev!,
                  bank_name: value as BankName,
                  journal_number: value === "Cash" ? "" : prev!.journal_number,
                }))
              }
            >
              <SelectTrigger className="h-11 md:h-8" aria-label="Method, combined payment">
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
            <div className="flex h-11 items-center rounded-md border px-3 text-sm md:h-8">{payer.bank_name}</div>
          )}
          {isEditing && bank === "Cash" ? (
            <div className="flex h-11 items-center rounded-md border px-3 text-xs text-muted-foreground md:h-8">Journal not required</div>
          ) : (
            <Input
              value={isEditing ? (editState?.journal_number ?? "") : (payer.journal_number ?? "")}
              disabled={!isEditing}
              onChange={(e) => setEditState((prev) => ({ ...prev!, journal_number: e.target.value }))}
              placeholder="Journal number"
              aria-label="Journal number, combined payment"
              className="h-11 md:h-8"
            />
          )}
          <div className="flex items-center justify-end gap-1">
            {isEditing ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => handleSaveGroup(g.id)}
                  disabled={saving}
                  aria-label="Save changes"
                  className="h-11 w-11 p-0 text-green-700 hover:bg-green-50 hover:text-green-800 md:h-8 md:w-8"
                >
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={handleCancel}
                  disabled={saving}
                  aria-label="Cancel editing"
                  className="h-11 w-11 p-0 text-red-600 hover:bg-red-50 hover:text-red-700 md:h-8 md:w-8"
                >
                  <XIcon className="h-4 w-4" />
                </Button>
              </>
            ) : canCorrect ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => handleEditGroup(g)}
                aria-label="Edit payer of combined payment"
                className="h-11 w-11 p-0 text-muted-foreground hover:text-foreground md:h-8 md:w-8"
              >
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    );
  };

  const renderCombinedCard = (g: CombinedPaymentRecord) => {
    const isExpanded = expandedId === g.id;
    return (
      <li
        key={g.id}
        className={`rounded-xl border bg-background p-4 shadow-sm ${isExpanded ? "border-l-4 border-l-primary/50" : ""}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{formatDate(g.created_at)}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums">{formatNu(g.total_amount)}</p>
            {g.discount > 0 && <p className="text-xs text-muted-foreground">after {formatNu(g.discount)} discount</p>}
          </div>
          <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary-ink">
            {combinedMethod(g)}
          </span>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {combinedBadge(g)} &middot; {combinedTablesLabel(g)}
        </p>
        <div className="mt-3 flex gap-2">
          <Button variant="outline" className="h-11 flex-1" onClick={() => openReceipt(g.receipt_payment_id)}>
            <Printer className="h-4 w-4" />
            View bill
          </Button>
          <Button
            variant="ghost"
            className="h-11 flex-1 text-muted-foreground hover:text-foreground"
            onClick={() => toggleExpanded(g.id)}
            aria-expanded={isExpanded}
            aria-controls={`payment-details-card-${g.id}`}
          >
            {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            {isExpanded ? "Hide details" : "Details"}
          </Button>
        </div>
        {isExpanded && (
          <div id={`payment-details-card-${g.id}`} className="mt-3 border-t pt-3">
            {renderCombinedDetails(g)}
          </div>
        )}
      </li>
    );
  };

  const renderCombinedRows = (g: CombinedPaymentRecord) => {
    const isExpanded = expandedId === g.id;
    return (
      <Fragment key={g.id}>
        <TableRow className={isExpanded ? "border-l-4 border-l-primary/50" : undefined}>
          <TableCell className="text-muted-foreground whitespace-nowrap text-xs">{formatDate(g.created_at)}</TableCell>
          <TableCell className="whitespace-nowrap">{combinedBadge(g)}</TableCell>
          <TableCell>
            <span className="inline-flex items-center whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary-ink">
              {combinedMethod(g)}
            </span>
          </TableCell>
          <TableCell className="truncate text-sm text-muted-foreground max-xl:max-w-[8rem]" title={combinedTablesLabel(g)}>
            {combinedTablesLabel(g)}
          </TableCell>
          <TableCell className="text-right whitespace-nowrap">
            <span className="font-semibold tabular-nums">{formatNu(g.total_amount)}</span>
            {g.discount > 0 && <span className="block text-xs text-muted-foreground">after {formatNu(g.discount)} discount</span>}
          </TableCell>
          <TableCell className="whitespace-nowrap text-right max-xl:sticky max-xl:right-0 max-xl:bg-background max-xl:shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.12)]">
            <div className="flex items-center justify-end gap-1">
              <Button size="sm" variant="outline" onClick={() => openReceipt(g.receipt_payment_id)} className="h-8 px-2">
                <Printer className="mr-1 h-3.5 w-3.5" />
                View bill
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => toggleExpanded(g.id)}
                aria-expanded={isExpanded}
                aria-controls={`payment-details-${g.id}`}
                className="h-8 justify-end px-2 text-muted-foreground hover:text-foreground"
              >
                {isExpanded ? (
                  <>
                    <ChevronUp className="mr-1 h-3.5 w-3.5" /> <span className="max-xl:sr-only">Hide</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="mr-1 h-3.5 w-3.5" /> <span className="max-xl:sr-only">Details</span>
                  </>
                )}
              </Button>
            </div>
          </TableCell>
        </TableRow>
        {isExpanded && (
          <TableRow id={`payment-details-${g.id}`}>
            <TableCell colSpan={6} className="border-l-4 border-l-primary/50">
              {renderCombinedDetails(g)}
            </TableCell>
          </TableRow>
        )}
      </Fragment>
    );
  };

  return (
    <div
      className={`space-y-4 transition-opacity ${isPending ? "opacity-60" : ""}`}
    >
      {/* Filters row */}
      <div className="flex flex-col sm:flex-row gap-3 flex-wrap sm:items-end">
        {/* Search: journal no. or phone */}
        <div className="w-full sm:w-72">
          <label
            htmlFor={searchId}
            className="mb-1 block text-xs font-medium text-muted-foreground"
          >
            Search
          </label>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
            <Input
              id={searchId}
              placeholder="Journal no., phone, table or reason"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="pl-9 pr-11 h-11 md:h-9 coarse:h-11"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput("");
                  navigate({ search: "" });
                }}
                aria-label="Clear search"
                className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Date filter */}
        <div>
          <label
            htmlFor={dateId}
            className="mb-1 block text-xs font-medium text-muted-foreground"
          >
            Date
          </label>
          <div className="flex items-center gap-1">
            <div className="relative flex-1 sm:flex-none">
              <CalendarIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
              <Input
                id={dateId}
                type="date"
                value={query.date}
                onChange={(e) => navigate({ date: e.target.value })}
                className="pl-9 w-full sm:w-44 h-11 md:h-9 coarse:h-11"
              />
            </div>
            {query.date && (
              <button
                type="button"
                onClick={() => navigate({ date: "" })}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground md:h-9 md:w-9 coarse:h-11 coarse:w-11"
                aria-label="Clear date"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Bank / method filter */}
        <div className="w-full sm:w-44">
          <label
            htmlFor={methodId}
            className="mb-1 block text-xs font-medium text-muted-foreground"
          >
            Method
          </label>
          <Select
            value={query.bank}
            onValueChange={(v) => navigate({ bank: v })}
          >
            <SelectTrigger id={methodId} className="w-full h-11 md:h-9 coarse:h-11">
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

        {/* Type: payments, write-offs or both. A bank shows payments only (a write-off has no bank). */}
        <div className="w-full sm:w-40">
          <label
            htmlFor={typeId}
            className="mb-1 block text-xs font-medium text-muted-foreground"
          >
            Type
          </label>
          <Select
            value={query.type}
            onValueChange={(v) => navigate({ type: v as TransactionsType })}
          >
            <SelectTrigger id={typeId} className="w-full h-11 md:h-10 coarse:h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="bg-white">
              {(Object.keys(TYPE_LABELS) as TransactionsType[]).map((t) => (
                <SelectItem key={t} value={t}>
                  {TYPE_LABELS[t]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* What came in and what was written off, for the rows that match. Write-offs are never revenue. A card is left
          out where it can only be zero: no Received for write-offs, no Written off for payments. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {query.type !== "written_off" && (
          <div className="rounded-xl border border-green-200 bg-green-50 px-4 py-3">
            <p className="text-sm font-medium text-green-800">Received</p>
            <p className="mt-1 whitespace-nowrap font-heading text-2xl font-semibold tabular-nums text-green-900">
              {formatNu(received)}
            </p>
            <p className="mt-0.5 text-xs text-green-800/80">Payments taken</p>
          </div>
        )}
        {(query.type === "all" || query.type === "written_off") && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3">
            <p className="text-sm font-medium text-red-800">Written off</p>
            <p className="mt-1 whitespace-nowrap font-heading text-2xl font-semibold tabular-nums text-red-900">
              {formatNu(writtenOff)}
            </p>
            <p className="mt-0.5 text-xs text-red-800/80">Not received, never counted as revenue</p>
          </div>
        )}
        <div className="rounded-xl border bg-card px-4 py-3">
          <p className="text-sm font-medium text-muted-foreground">Transactions</p>
          <p className="mt-1 font-heading text-2xl font-semibold tabular-nums text-foreground">{total}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{isFiltered ? `Showing ${total} of ${allTotal}` : "All transactions"}</p>
        </div>
      </div>

      {entries.length === 0 ? (
        <div className="rounded-xl border border-dashed py-12 text-center text-sm text-muted-foreground">
          <p>No transactions in this range.</p>
          <Button
            variant="outline"
            className="mt-4"
            onClick={() => {
              setSearchInput("");
              navigate({ search: "", bank: "all", date: "", type: "all" });
            }}
          >
            Clear filters
          </Button>
        </div>
      ) : (
        <>
          {/* Phone: one card per payment */}
          <ul className="space-y-3 sm:hidden">
            {paginated.map((entry) => {
              if (entry.kind === "written_off") return renderWriteOffCard(entry.writeOff);
              if (entry.kind === "combined") return renderCombinedCard(entry.group);
              const p = entry.payment;
              const isExpanded = expandedId === p.id;
              const participants = getParticipants(p);
              const amount = amountOf(p);
              return (
                <li
                  key={p.id}
                  className={`rounded-xl border bg-background p-4 shadow-sm ${
                    isExpanded ? "border-l-4 border-l-primary/50" : ""
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs text-muted-foreground">
                        {formatDate(p.created_at)}
                      </p>
                      <p className="mt-1 text-lg font-semibold tabular-nums">
                        {amount != null ? (
                          formatNu(amount)
                        ) : (
                          <span className="text-muted-foreground">
                            No amount
                          </span>
                        )}
                      </p>
                      {Number(p.discount_amount) > 0 && (
                        <p className="text-xs text-muted-foreground">after {formatNu(Number(p.discount_amount))} discount</p>
                      )}
                    </div>
                    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary-ink">
                      {getMethodSummary(p)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {p.order?.kind === "takeaway" && <>Take away &middot; </>}
                    {getSplitSummary(p)} &middot;{" "}
                    {peopleLabel(
                      participants.length || p.participant_count || 0,
                    )}
                  </p>
                  <div className="mt-3 flex gap-2">
                    <Button
                      variant="outline"
                      className="h-11 flex-1"
                      onClick={() => openReceipt(p.id)}
                    >
                      <Printer className="h-4 w-4" />
                      View bill
                    </Button>
                    <Button
                      variant="ghost"
                      className="h-11 flex-1 text-muted-foreground hover:text-foreground"
                      onClick={() => toggleExpanded(p.id)}
                      aria-expanded={isExpanded}
                      aria-controls={`payment-details-card-${p.id}`}
                    >
                      {isExpanded ? (
                        <ChevronUp className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                      {isExpanded ? "Hide details" : "Details"}
                    </Button>
                  </div>
                  {isExpanded && (
                    <div
                      id={`payment-details-card-${p.id}`}
                      className="mt-3 border-t pt-3"
                    >
                      {renderDetails(p)}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {/* sm and up: scrollable table */}
          <div className="hidden rounded-xl border shadow-sm overflow-hidden sm:block">
            <div className="overflow-x-auto overflow-y-auto max-h-[60vh]">
              <Table className="min-w-0 table-auto max-xl:[&_td]:px-2 max-xl:[&_th]:px-2 xl:min-w-[860px] xl:table-fixed">
                <TableHeader className="sticky top-0 z-10 bg-muted/80 backdrop-blur">
                  <TableRow>
                    <TableHead
                      className="whitespace-nowrap xl:w-1/6"
                      aria-sort={
                        query.sortDir === "desc" ? "descending" : "ascending"
                      }
                    >
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 select-none"
                        onClick={() =>
                          navigate({
                            sortDir: query.sortDir === "desc" ? "asc" : "desc",
                          })
                        }
                      >
                        Date
                        <SortIcon className="h-3.5 w-3.5 text-muted-foreground" />
                        <span className="sr-only">
                          , sorted{" "}
                          {query.sortDir === "desc"
                            ? "newest first"
                            : "oldest first"}
                          . Activate to reverse.
                        </span>
                      </button>
                    </TableHead>
                    <TableHead className="xl:w-1/6">Type</TableHead>
                    {/* a write-off row shows its table and its reason in these two columns */}
                    <TableHead className="xl:w-1/6">Method or table</TableHead>
                    <TableHead className="xl:w-1/6">Payers or reason</TableHead>
                    <TableHead className="text-right whitespace-nowrap xl:w-1/6">
                      Amount
                    </TableHead>
                    {/* Below 1280px the table scrolls sideways; the actions stay in view on the right. */}
                    <TableHead className="whitespace-nowrap text-right xl:w-[220px] max-xl:sticky max-xl:right-0 max-xl:bg-muted max-xl:shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.12)]">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginated.map((entry) => {
                    if (entry.kind === "written_off") return renderWriteOffRows(entry.writeOff);
                    if (entry.kind === "combined") return renderCombinedRows(entry.group);
                    const p = entry.payment;
                    const isExpanded = expandedId === p.id;
                    const participants = getParticipants(p);
                    const amount = amountOf(p);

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
                            {p.order?.kind === "takeaway" && (
                              <span className="ml-1.5 inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
                                Take away
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-primary/10 text-primary-ink whitespace-nowrap">
                              {getMethodSummary(p)}
                            </span>
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                            {peopleLabel(
                              participants.length || p.participant_count || 0,
                            )}
                          </TableCell>
                          <TableCell className="text-right font-semibold tabular-nums whitespace-nowrap">
                            {amount != null ? (
                              formatNu(amount)
                            ) : (
                              <span className="text-muted-foreground/50">
                                —
                              </span>
                            )}
                            {Number(p.discount_amount) > 0 && (
                              <span className="block text-xs font-normal text-muted-foreground">
                                after {formatNu(Number(p.discount_amount))} discount
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-right max-xl:sticky max-xl:right-0 max-xl:bg-background max-xl:shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.12)]">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => openReceipt(p.id)}
                                className="h-8 px-2"
                              >
                                <Printer className="h-3.5 w-3.5 mr-1" />
                                View bill
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => toggleExpanded(p.id)}
                                aria-expanded={isExpanded}
                                aria-controls={`payment-details-${p.id}`}
                                className="h-8 px-2 text-muted-foreground hover:text-foreground justify-end"
                              >
                                {isExpanded ? (
                                  <>
                                    <ChevronUp className="h-3.5 w-3.5 mr-1" />{" "}
                                    <span className="max-xl:sr-only">Hide</span>
                                  </>
                                ) : (
                                  <>
                                    <ChevronDown className="h-3.5 w-3.5 mr-1" />{" "}
                                    <span className="max-xl:sr-only">Details</span>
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
                              {renderDetails(p)}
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
            <div className="flex flex-col gap-3 text-sm sm:flex-row sm:items-center sm:justify-between">
              <span className="text-muted-foreground">
                Page {safePage} of {totalPages} &middot; {total}{" "}
                {total === 1 ? "result" : "results"}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => navigate({ page: safePage - 1 })}
                  disabled={safePage === 1}
                  className="h-11 flex-1 px-3 sm:h-8 sm:flex-none"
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
                        className="hidden px-1 text-muted-foreground sm:inline"
                      >
                        …
                      </span>
                    ) : (
                      <Button
                        key={item}
                        variant={safePage === item ? "default" : "outline"}
                        size="sm"
                        onClick={() => navigate({ page: item as number })}
                        aria-label={`Page ${item}`}
                        aria-current={safePage === item ? "page" : undefined}
                        className="hidden h-8 w-8 p-0 sm:inline-flex"
                      >
                        {item}
                      </Button>
                    ),
                  )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => navigate({ page: safePage + 1 })}
                  disabled={safePage === totalPages}
                  className="h-11 flex-1 px-3 sm:h-8 sm:flex-none"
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
