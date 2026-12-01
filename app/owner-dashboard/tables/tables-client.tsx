// app/owner-dashboard/tables/tables-client.tsx
"use client";

import { Button } from "@/components/ui/shadcn-button";
import { Input } from "@/components/ui/input";
import TableCard from "@/components/table/tableCard";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { RestaurantTable } from "@/lib/types/table-management";
import { getTables } from "@/lib/actions/table/actions";
import { getTablesWithOrderStatus } from "@/lib/actions/order/actions";
import { Download, Info, Loader2, Palette, Plus, Search, X, QrCode } from "lucide-react";
import toast from "react-hot-toast";
import { downloadAllQrCards } from "@/lib/utils/bulk-qr-download";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TablesError } from "@/components/ui/dashboard-error";
import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { TablesSkeleton } from "@/components/table/tables-skeleton";
import { QrCardEditor } from "@/components/qr-card/qr-card-editor";

// Header buttons: touch-sized on a phone, the same 36px as the info button on a desktop.
const HEADER_BUTTON = "h-11 py-0 md:h-9";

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
  canCustomizeQrCard = false,
}: {
  /** Loaded on the server; null makes the page fetch them itself. */
  initialTables: RestaurantTable[] | null;
  /** Only the owner may change how the printed QR card looks. */
  canCustomizeQrCard?: boolean;
}) {
  const [tables, setTables] = useState<RestaurantTable[]>(initialTables ?? []);
  const [isLoading, setIsLoading] = useState(initialTables === null);
  const [error, setError] = useState<string | null>(null);
  const [showNewTable, setShowNewTable] = useState(false);
  const [showQrEditor, setShowQrEditor] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<{ done: number; total: number } | null>(null);
  const [query, setQuery] = useState("");
  const newTableRef = useRef<HTMLDivElement>(null);
  // table id -> the pending bill total (occupied) or null (free). Empty until it has loaded, and left
  // empty if it cannot load: the cards then simply show no status.
  const [occupancy, setOccupancy] = useState<Record<string, number | null>>({});

  const fetchOccupancy = useCallback(async () => {
    try {
      const result = await getTablesWithOrderStatus();
      if (result.success && result.tables) {
        const next: Record<string, number | null> = {};
        for (const t of result.tables) {
          next[t.id] = t.active_order ? Number(t.active_order.total) : null;
        }
        setOccupancy(next);
      }
    } catch (error) {
      console.error("Error fetching table status:", error);
    }
  }, []);

  // Status is read-only and refreshed when the page is opened, when the tab is shown again, and after
  // an edit; it is not live.
  useEffect(() => {
    const first = setTimeout(fetchOccupancy, 0);
    const onVisible = () => {
      if (document.visibilityState === "visible") fetchOccupancy();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(first);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [fetchOccupancy]);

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

  // All the QR cards in one ZIP, for printing them together.
  const handleDownloadAll = async () => {
    if (downloadProgress) return;
    setDownloadProgress({ done: 0, total: tables.length });
    try {
      const result = await downloadAllQrCards(tables, (done, total) => setDownloadProgress({ done, total }));
      if (result.done === 0) {
        toast.error("Could not make the QR cards. Please try again.");
      } else if (result.failed.length > 0) {
        toast.error(`Downloaded ${result.done} cards. Not made: ${result.failed.join(", ")}.`);
      } else {
        toast.success(`${result.done} QR cards downloaded as qr-cards.zip`);
      }
    } catch (error) {
      console.error("Bulk QR download failed:", error);
      toast.error("Could not make the QR cards. Please try again.");
    } finally {
      setDownloadProgress(null);
    }
  };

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
    fetchOccupancy();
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
    return <TablesSkeleton />;
  }

  if (error) {
    return <TablesError message={error} onRetry={fetchTables} />;
  }

  const showSearch = tables.length >= SEARCH_FROM;
  // Group headings only help when there is more than one group to tell apart
  const showGroupHeadings = groups.length > 1;

  return (
    <PageShell>
      <PageHeader
        title="Tables"
        description="Add tables, then print a QR card for each one so guests can open your menu from their seat."
        count={tables.length > 0 ? tables.length : undefined}
        actions={
          <>
            {tables.length > 0 ? (
              <DropdownMenu>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-muted-foreground hover:bg-transparent hover:text-primary-ink data-[state=open]:text-primary-ink"
                        aria-label="How QR cards work"
                      >
                        <Info className="size-5" />
                      </Button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent>How QR cards work</TooltipContent>
                </Tooltip>
                <DropdownMenuContent align="start" sideOffset={6} className="w-80 p-4">
                  <p className="mb-3 text-sm font-semibold">How QR cards work</p>
                  <ol className="space-y-2.5 text-sm text-muted-foreground">
                    {[
                      "Choose QR card on a table to open its card",
                      "Download the card, or all of them at once",
                      "Print it and place it on that table",
                      "Guests scan it to see your menu and order",
                    ].map((step, i) => (
                      <li key={step} className="flex items-start gap-3">
                        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary-ink">
                          {i + 1}
                        </span>
                        <span className="pt-0.5">{step}</span>
                      </li>
                    ))}
                  </ol>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {canCustomizeQrCard ? (
              <Button variant="outline" className={HEADER_BUTTON} onClick={() => setShowQrEditor(true)}>
                <Palette className="h-4 w-4" />
                Customize QR card
              </Button>
            ) : null}
            {tables.length > 0 ? (
              <Button
                variant="outline"
                className={HEADER_BUTTON}
                onClick={handleDownloadAll}
                disabled={downloadProgress !== null}
              >
                {downloadProgress ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                {downloadProgress ? `Preparing ${downloadProgress.done} of ${downloadProgress.total}` : "Download all QR cards"}
              </Button>
            ) : null}
            {tables.length > 0 ? (
              <Button
                variant="default"
                className={HEADER_BUTTON}
                onClick={handleAddTable}
                disabled={showNewTable}
              >
                <Plus className="h-4 w-4" />
                Add table
              </Button>
            ) : null}
          </>
        }
      />

      <div>
        <div className="min-w-0 space-y-6">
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
                  className="absolute right-0 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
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
                <h2 className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
                  {group.name || "Tables"}
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                    {group.items.length}
                  </span>
                </h2>
              )}
              <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))]">
                {group.items.map((table) => (
                  <TableCard
                    key={table.id}
                    table={table}
                    occupiedTotal={occupancy[table.id]}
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

          {tables.length === 0 && !showNewTable && (
            <div className="rounded-xl border border-dashed px-4 py-12 text-center">
              <div className="mx-auto max-w-md">
                <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-muted">
                  <QrCode className="h-7 w-7 text-muted-foreground" />
                </div>
                <h2 className="mb-1 text-lg font-semibold">No tables yet</h2>
                <p className="mb-5 text-sm text-muted-foreground">
                  Add your first table to print its QR card. Guests scan it to see
                  your menu and order.
                </p>
                <Button variant="default" onClick={handleAddTable}>
                  <Plus className="h-4 w-4" />
                  Add table
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      {canCustomizeQrCard ? <QrCardEditor open={showQrEditor} onOpenChange={setShowQrEditor} /> : null}
    </PageShell>
  );
}
