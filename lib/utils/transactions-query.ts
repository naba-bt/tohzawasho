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

/** Which rows the page lists: both (the default), payments only, take away payments only, or write-offs only. */
export type TransactionsType = "all" | "payments" | "takeaway" | "written_off";
const TYPES: readonly TransactionsType[] = ["all", "payments", "takeaway", "written_off"];

export interface TransactionsQuery {
  page: number;
  search: string;
  /** A bank from BANK_OPTIONS, or "all". A bank shows payments only: a write-off has no bank. */
  bank: string;
  type: TransactionsType;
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
  const type = first(params.type) as TransactionsType;

  return {
    page: Number.isFinite(page) && page > 0 ? page : 1,
    search: first(params.q).trim().slice(0, 100),
    bank: (BANK_OPTIONS as readonly string[]).includes(bank) ? bank : "all",
    type: TYPES.includes(type) ? type : "all",
    date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "",
    sortDir: first(params.sort) === "asc" ? "asc" : "desc",
  };
}

/** The URL query string for a state; defaults are left out to keep URLs short. */
export function transactionsQueryString(query: TransactionsQuery): string {
  const params = new URLSearchParams();
  if (query.search) params.set("q", query.search);
  if (query.bank !== "all") params.set("bank", query.bank);
  if (query.type !== "all") params.set("type", query.type);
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

/** A search as a Postgres ILIKE pattern that matches the text anywhere: %, _ and \ typed by the user are literal. */
export function containsPattern(search: string): string | null {
  const q = search.trim();
  if (!q) return null;
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
