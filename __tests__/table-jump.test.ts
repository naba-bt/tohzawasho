import { describe, expect, it } from "vitest";
import { findTable, matchTables } from "@/components/order/TableJump";

const tables = [{ table_number: "T1" }, { table_number: "T14" }, { table_number: "T27" }, { table_number: "12" }];

describe("findTable", () => {
  it("finds a table by its full number, in any case or spacing", () => {
    expect(findTable(tables, "T14")).toBe(tables[1]);
    expect(findTable(tables, " t14 ")).toBe(tables[1]);
    expect(findTable(tables, "table 14")).toBe(tables[1]);
  });

  it("finds a lettered table by its bare number", () => {
    expect(findTable(tables, "14")).toBe(tables[1]);
    expect(findTable(tables, "27")).toBe(tables[2]);
  });

  it("prefers an exact match over a prefixed one", () => {
    expect(findTable(tables, "12")).toBe(tables[3]);
  });

  it("returns null for nothing, a missing table, or a partial number", () => {
    expect(findTable(tables, "")).toBeNull();
    expect(findTable(tables, "99")).toBeNull();
    expect(findTable(tables, "1")).toBe(tables[0]);
    expect(findTable(tables, "T")).toBeNull();
  });

  it("returns null when a bare number is ambiguous", () => {
    const both = [{ table_number: "A5" }, { table_number: "B5" }];
    expect(findTable(both, "5")).toBeNull();
  });

  it("ignores punctuation and leading zeros", () => {
    const named = [{ table_number: "T-14" }, { table_number: "01" }, { table_number: "T10" }];
    expect(findTable(named, "14")).toBe(named[0]);
    expect(findTable(named, "t14")).toBe(named[0]);
    expect(findTable(named, "1")).toBe(named[1]);
    expect(findTable(named, "10")).toBe(named[2]);
    expect(findTable(named, "T010")).toBe(named[2]);
  });
});

describe("matchTables", () => {
  it("lists every table an ambiguous number could be", () => {
    const both = [{ table_number: "A5" }, { table_number: "B5" }, { table_number: "C6" }];
    expect(matchTables(both, "5")).toEqual([both[0], both[1]]);
  });

  it("gives only the exact table when there is one", () => {
    const mixed = [{ table_number: "12" }, { table_number: "T12" }];
    expect(matchTables(mixed, "12")).toEqual([mixed[0]]);
  });
});
