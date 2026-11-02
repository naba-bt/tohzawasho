// Filters, sorting and paging for the transactions page. They live in the URL so the
// server only loads the page being viewed (instead of every payment in the browser).
import { BANK_OPTIONS } from "@/lib/types/order";
import {
  APP_TIME_ZONE,
  endOfZonedDay,
  parseZonedDate,
} from "@/lib/utils/timezone";

export const TRANSACTIONS_PAGE_SIZE = 10;

export type SortDir = "asc" | "desc";

export interface TransactionsQuery {
  page: number;
  search: string;
  /** A bank from BANK_OPTIONS, or "all". */
  bank: string;
  /** "YYYY-MM-DD" in Bhutan time, or "" for any day. */
  date: string;
  sortDir: SortDir;
}

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

export function parseTransactionsQuery(params: SearchParams): TransactionsQuery {
  const page = Number.parseInt(first(params.page), 10);
  const bank = first(params.bank);
  const date = first(params.date);

  return {
    page: Number.isFinite(page) && page > 0 ? page : 1,
    search: first(params.q).trim().slice(0, 100),
    bank: (BANK_OPTIONS as readonly string[]).includes(bank) ? bank : "all",
    date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "",
    sortDir: first(params.sort) === "asc" ? "asc" : "desc",
  };
}

/** The URL query string for a state; defaults are left out to keep URLs short. */
export function transactionsQueryString(query: TransactionsQuery): string {
  const params = new URLSearchParams();
  if (query.search) params.set("q", query.search);
  if (query.bank !== "all") params.set("bank", query.bank);
  if (query.date) params.set("date", query.date);
  if (query.sortDir === "asc") params.set("sort", "asc");
  if (query.page > 1) params.set("page", String(query.page));
  return params.toString();
}

/** First and last instant of a Bhutan calendar day, as ISO strings. */
export function zonedDayRange(date: string): { start: string; end: string } {
  const day = parseZonedDate(date, APP_TIME_ZONE);
  return {
    start: day.toISOString(),
    end: endOfZonedDay(day, APP_TIME_ZONE).toISOString(),
  };
}

interface SearchableRow {
  journal_number?: string | null;
  phone_number?: string | null;
  participants_json?:
    | { phone_number?: string | null; journal_number?: string | null }[]
    | null;
}

/** Journal number or phone number on the payment or on any of its payers. */
export function matchesPaymentSearch(row: SearchableRow, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  const has = (value?: string | null) => !!value && value.toLowerCase().includes(q);
  return (
    has(row.journal_number) ||
    has(row.phone_number) ||
    (row.participants_json ?? []).some(
      (p) => has(p.phone_number) || has(p.journal_number),
    )
  );
}
