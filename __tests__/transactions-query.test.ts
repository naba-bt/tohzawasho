import { describe, expect, it } from "vitest";
import {
  containsPattern,
  parseTransactionsQuery,
  transactionsQueryString,
  zonedDayRange,
} from "@/lib/utils/transactions-query";

describe("parseTransactionsQuery", () => {
  it("falls back to defaults for missing or invalid values", () => {
    expect(
      parseTransactionsQuery({ page: "-3", bank: "Not A Bank", date: "yesterday", sort: "up" }),
    ).toEqual({ page: 1, search: "", bank: "all", type: "all", date: "", sortDir: "desc" });
    expect(parseTransactionsQuery({ type: "refunds" }).type).toBe("all");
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
        type: "written_off",
      }),
    ).toEqual({ page: 3, search: "8123", bank: "Cash", type: "written_off", date: "2026-10-27", sortDir: "asc" });
  });

  it("round-trips through the query string and omits defaults", () => {
    expect(transactionsQueryString(parseTransactionsQuery({}))).toBe("");
    const query = parseTransactionsQuery({ q: "abc", bank: "Cash", type: "payments", date: "2026-10-27", sort: "asc", page: "2" });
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

describe("containsPattern", () => {
  it("matches the text anywhere, and nothing at all for an empty search", () => {
    expect(containsPattern("  jrn-1 ")).toBe("%jrn-1%");
    expect(containsPattern("   ")).toBeNull();
  });

  it("treats %, _ and a backslash typed by the owner as plain characters", () => {
    expect(containsPattern("100%")).toBe("%100\\%%");
    expect(containsPattern("a_b")).toBe("%a\\_b%");
    expect(containsPattern("a\\b")).toBe("%a\\\\b%");
  });
});
