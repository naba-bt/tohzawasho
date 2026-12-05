"use client";

import { useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { TableWithOrder } from "@/lib/types/order";

// Lower case, without a leading "table", spaces or punctuation, and without leading zeros on a number: "Table T-014",
// "t 14" and "T14" all read the same.
const key = (s: string) =>
  s
    .toLowerCase()
    .trim()
    .replace(/^table/, "")
    .replace(/[^a-z0-9]/g, "")
    .replace(/(^|[a-z])0+(?=\d)/g, "$1");

/**
 * Every table a typed number could mean. An exact match wins ("12" is table "12" even when there is a "T12"); otherwise a
 * bare number matches each table whose number is a letter prefix plus that number ("14" finds "T14"; "5" finds both "A5"
 * and "B5").
 */
export function matchTables<T extends Pick<TableWithOrder, "table_number">>(tables: T[], typed: string): T[] {
  const k = key(typed);
  if (!k) return [];
  const exact = tables.filter((t) => key(String(t.table_number)) === k);
  if (exact.length > 0 || !/^\d+$/.test(k)) return exact;
  return tables.filter((t) => key(String(t.table_number)).replace(/^[a-z]+/, "") === k);
}

/** The one table a typed number means, or null when nothing (or more than one table) matches. */
export function findTable<T extends Pick<TableWithOrder, "table_number">>(tables: T[], typed: string): T | null {
  const matches = matchTables(tables, typed);
  return matches.length === 1 ? matches[0] : null;
}

// A small "jump to table" box: type a number and press Enter to open that table, so a bill or a question about
// "table 14" does not mean scrolling a grid of thirty.
export default function TableJump({
  tables,
  onJump,
}: {
  tables: TableWithOrder[];
  onJump: (table: TableWithOrder) => void;
}) {
  const [value, setValue] = useState("");
  // Why the typed number opened nothing: no such table, or more than one table it could be.
  const [missed, setMissed] = useState<string | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const typed = value.trim();
    if (!typed) return;
    const matches = matchTables(tables, typed);
    if (matches.length !== 1) {
      const names = matches.map((t) => t.table_number);
      setMissed(
        names.length === 0
          ? `No table "${typed}"`
          : `"${typed}" could be ${names.slice(0, 3).join(", ")}${names.length > 3 ? "…" : ""}. Type the full name.`,
      );
      return;
    }
    setValue("");
    setMissed(null);
    onJump(matches[0]);
  };

  return (
    <form onSubmit={submit} role="search" className="relative w-full sm:w-52 sm:shrink-0">
      <label htmlFor="jump-to-table" className="sr-only">
        Find table
      </label>
      <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input
        id="jump-to-table"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setMissed(null);
        }}
        inputMode="search"
        enterKeyHint="go"
        autoComplete="off"
        placeholder="Find table"
        aria-invalid={missed !== null}
        aria-describedby={missed !== null ? "jump-to-table-miss" : undefined}
        className="pl-9"
      />
      </div>
      {/* On a phone the message takes its own line under the field, so it never covers the buttons below; beside other
          buttons in a wider header it hangs under the field without moving them. */}
      <p
        id="jump-to-table-miss"
        role="status"
        className={
          missed !== null
            ? "mt-1 text-xs text-destructive sm:absolute sm:right-0 sm:top-full sm:z-10 sm:w-max sm:max-w-64 sm:rounded sm:bg-background sm:px-1"
            : "sr-only"
        }
      >
        {missed ?? ""}
      </p>
    </form>
  );
}
