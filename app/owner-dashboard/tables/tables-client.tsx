// app/owner-dashboard/tables/tables-client.tsx
"use client";

import { Button } from "@/components/ui/shadcn-button";
import { Input } from "@/components/ui/input";
import TableCard from "@/components/table/tableCard";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { RestaurantTable } from "@/lib/types/table-management";
import { getTables } from "@/lib/actions/table/actions";
import { Plus, Search, X } from "lucide-react";
import { TablesLoading } from "@/components/ui/dashboard-loading";
import { TablesError } from "@/components/ui/dashboard-error";

// Search only helps once the list is long enough to need it.
const SEARCH_FROM = 9;

// "BC-1", "BC-2" belong to the group "BC", "A2" to "A", plain numbers and names without a number
// to none. The tables arrive in natural order, so a group's tables are already together.
function groupOf(tableNumber: string): string {
  if (!/\d/.test(tableNumber)) return "";
  return tableNumber.replace(/[\s\-_.]*\d.*$/, "").trim();
}

export default function TablesClient({
  initialTables,
}: {
  /** Loaded on the server; null makes the page fetch them itself. */
  initialTables: RestaurantTable[] | null;
}) {
  const [tables, setTables] = useState<RestaurantTable[]>(initialTables ?? []);
  const [isLoading, setIsLoading] = useState(initialTables === null);
  const [error, setError] = useState<string | null>(null);
  const [showNewTable, setShowNewTable] = useState(false);
  const [query, setQuery] = useState("");
  const newTableRef = useRef<HTMLDivElement>(null);

  const fetchTables = useCallback(async () => {
    try {
      setError(null);
      const result = await getTables();
      if (result.success && result.tables) {
        setTables(result.tables);
      } else {
        setError(result.error || "Failed to fetch tables");
      }
    } catch (error) {
      console.error("Error fetching tables:", error);
      setError("Failed to fetch tables");
    } finally {
      setIsLoading(false);
    }
  }, []);

  // The server already supplied the tables, so only fetch when it did not.
  const hasInitialData = useRef(initialTables !== null);
  useEffect(() => {
    if (hasInitialData.current) {
      hasInitialData.current = false;
      return;
    }
    fetchTables();
  }, [fetchTables]);

  const handleAddTable = () => {
    setShowNewTable(true);
  };

  useEffect(() => {
    if (showNewTable && newTableRef.current) {
      newTableRef.current.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
  }, [showNewTable]);

  const handleDeleteTable = (id: string) => {
    setTables((prevTables) => prevTables.filter((table) => table.id !== id));
  };

  const handleTableUpdate = () => {
    setShowNewTable(false);
    fetchTables();
  };

  const searchTerm = query.trim().toLowerCase();
  const visibleTables = useMemo(
    () =>
      searchTerm
        ? tables.filter((table) =>
            String(table.table_number).toLowerCase().includes(searchTerm),
          )
        : tables,
    [tables, searchTerm],
  );

  // Tables split into groups (the numbered ones, then BC-1, BC-2, ...), in order of appearance
  const groups = useMemo(() => {
    const byName = new Map<string, RestaurantTable[]>();
    for (const table of visibleTables) {
      const name = groupOf(String(table.table_number));
      byName.set(name, [...(byName.get(name) ?? []), table]);
    }
    return [...byName.entries()].map(([name, items]) => ({ name, items }));
  }, [visibleTables]);

  if (isLoading) {
    return <TablesLoading />;
  }

  if (error) {
    return <TablesError message={error} onRetry={fetchTables} />;
  }

  const showSearch = tables.length >= SEARCH_FROM;
  // Group headings only help when there is more than one group to tell apart
  const showGroupHeadings = groups.length > 1;

  return (
    <div className="space-y-5 p-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            Table Management
            {tables.length > 0 && (
              <span className="rounded-full bg-muted px-2.5 py-0.5 text-sm font-medium text-muted-foreground">
                {tables.length}
              </span>
            )}
          </h1>
          <p className="text-muted-foreground">
            Create tables and generate QR codes for your restaurant
          </p>
        </div>
        <Button
          variant="default"
          onClick={handleAddTable}
          disabled={showNewTable}
        >
          <Plus className="h-4 w-4 mr-2" />
          Add Table
        </Button>
      </div>

      {/* Search, once there are enough tables to need it */}
      {showSearch && (
        <div className="relative max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search tables"
            aria-label="Search tables"
            className="h-10 pl-9 pr-9"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {/* New table: right under the header, where you can see it, not below a long list */}
      {showNewTable && (
        <div ref={newTableRef} className="max-w-md">
          <TableCard isNew onUpdate={handleTableUpdate} />
        </div>
      )}

      {/* Tables */}
      {groups.map((group) => (
        <section key={group.name || "tables"} className="space-y-2.5">
          {showGroupHeadings && (
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {group.name || "Tables"}
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium normal-case tracking-normal">
                {group.items.length}
              </span>
            </h2>
          )}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]">
            {group.items.map((table) => (
              <TableCard
                key={table.id}
                table={table}
                onDelete={handleDeleteTable}
                onUpdate={handleTableUpdate}
              />
            ))}
          </div>
        </section>
      ))}

      {tables.length > 0 && visibleTables.length === 0 && (
        <div className="rounded-xl border border-dashed py-10 text-center text-sm text-muted-foreground">
          No table matches &ldquo;{query.trim()}&rdquo;
        </div>
      )}

      {!isLoading && tables.length === 0 && !showNewTable && (
        <div className="text-center py-12">
          <div className="max-w-md mx-auto">
            <div className="w-16 h-16 mx-auto mb-4 bg-muted rounded-full flex items-center justify-center">
              <Plus className="h-8 w-8 text-muted-foreground" />
            </div>
            <h3 className="text-lg font-semibold mb-2">
              No tables created yet
            </h3>
            <p className="text-muted-foreground mb-4">
              Start by creating your first table to generate QR codes for your
              restaurant.
            </p>
            <Button variant="default" onClick={handleAddTable}>
              <Plus className="h-4 w-4 mr-2" />
              Create First Table
            </Button>
          </div>
        </div>
      )}

      {/* Instructions: open for a new restaurant, tucked away once there are many tables */}
      {tables.length > 0 && (
        <details
          className="group rounded-lg bg-muted/50 p-4"
          open={tables.length < SEARCH_FROM}
        >
          <summary className="cursor-pointer list-none font-semibold">
            How to use QR codes
            <span className="ml-2 text-xs font-normal text-muted-foreground group-open:hidden">
              (show)
            </span>
          </summary>
          <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
            <li>
              1. Click the QR code icon on any table to generate its QR code
            </li>
            <li>2. Download the QR code image</li>
            <li>
              3. Print and place it on the physical table in your restaurant
            </li>
            <li>4. Customers can scan the QR code to view your menu</li>
          </ul>
        </details>
      )}
    </div>
  );
}
