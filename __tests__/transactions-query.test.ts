import { describe, expect, it } from "vitest";
import {
  matchesPaymentSearch,
  parseTransactionsQuery,
  transactionsQueryString,
  zonedDayRange,
} from "@/lib/utils/transactions-query";

describe("parseTransactionsQuery", () => {
  it("falls back to defaults for missing or invalid values", () => {
    expect(
      parseTransactionsQuery({ page: "-3", bank: "Not A Bank", date: "yesterday", sort: "up" }),
    ).toEqual({ page: 1, search: "", bank: "all", date: "", sortDir: "desc" });
    expect(parseTransactionsQuery({ page: "abc" }).page).toBe(1);
  });

  it("reads valid values and takes the first of repeated params", () => {
    expect(
      parseTransactionsQuery({
        page: ["3", "9"],
        q: "  8123 ",
        bank: "Cash",
        date: "2026-10-27",
        sort: "asc",
      }),
    ).toEqual({ page: 3, search: "8123", bank: "Cash", date: "2026-10-27", sortDir: "asc" });
  });

  it("round-trips through the query string and omits defaults", () => {
    expect(transactionsQueryString(parseTransactionsQuery({}))).toBe("");
    const query = parseTransactionsQuery({ q: "abc", bank: "Cash", date: "2026-10-27", sort: "asc", page: "2" });
    expect(parseTransactionsQuery(Object.fromEntries(new URLSearchParams(transactionsQueryString(query))))).toEqual(query);
  });
});

describe("zonedDayRange", () => {
  it("is the Bhutan calendar day (UTC+6), not the UTC day", () => {
    expect(zonedDayRange("2026-10-27")).toEqual({
      start: "2026-10-26T18:00:00.000Z",
      end: "2026-10-27T17:59:59.999Z",
    });
  });
});

describe("matchesPaymentSearch", () => {
  const row = {
    journal_number: "JRN-100",
    phone_number: "17111111",
    participants_json: [
      { phone_number: "17222222", journal_number: "JRN-200" },
      { phone_number: "17333333", journal_number: null },
    ],
  };

  it("matches the payment and any payer, ignoring case", () => {
    expect(matchesPaymentSearch(row, "jrn-100")).toBe(true);
    expect(matchesPaymentSearch(row, "17333")).toBe(true);
    expect(matchesPaymentSearch(row, "JRN-200")).toBe(true);
    expect(matchesPaymentSearch(row, "nothing")).toBe(false);
  });

  it("matches everything when the search is empty", () => {
    expect(matchesPaymentSearch(row, "  ")).toBe(true);
    expect(matchesPaymentSearch({}, "x")).toBe(false);
  });
});
