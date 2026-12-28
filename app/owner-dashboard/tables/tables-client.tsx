// app/owner-dashboard/tables/tables-client.tsx
"use client";

import { Button } from "@/components/ui/shadcn-button";
import { Input } from "@/components/ui/input";
import { SettleOpenBills } from "@/components/billing/SettleOpenBills";
import TableCard from "@/components/table/tableCard";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import type { OpenBills } from "@/lib/orders/settle";
import { RestaurantTable } from "@/lib/types/table-management";
import { getTables } from "@/lib/actions/table/actions";
import { getTablesWithOrderStatus } from "@/lib/actions/order/actions";
import { ChevronDown, Download, Palette, Plus, Search, X, QrCode } from "lucide-react";
import { TableFormDialog } from "@/components/table/TableFormDialog";
import { DownloadQrDialog } from "@/components/table/DownloadQrDialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TablesError } from "@/components/ui/dashboard-error";
import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { useWaiterCalls } from "@/components/staff/useWaiterCalls";
import { WaiterCallsPanel } from "@/components/staff/WaiterCallsPanel";
import { TablesSkeleton } from "@/components/table/tables-skeleton";
import { QrCardEditor } from "@/components/qr-card/qr-card-editor";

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
  waiterCallsOn = false,
  openBills = null,
}: {
  /** Loaded on the server; null makes the page fetch them itself. */
  initialTables: RestaurantTable[] | null;
  /** Only the owner may change how the printed QR card looks. */
  canCustomizeQrCard?: boolean;
  /** Guests can call a waiter (Settings): the Waiter calls panel stays beside the tables, also with no call waiting. */
  waiterCallsOn?: boolean;
  /** Bills left open by a move to the Basic plan, for the days they can still be settled; null when there are none. */
  openBills?: OpenBills | null;
}) {
  const [tables, setTables] = useState<RestaurantTable[]>(initialTables ?? []);
  const [isLoading, setIsLoading] = useState(initialTables === null);
  const [error, setError] = useState<string | null>(null);
  const [showNewTable, setShowNewTable] = useState(false);
  const [editingTable, setEditingTable] = useState<RestaurantTable | null>(null);
  const [showQrEditor, setShowQrEditor] = useState(false);
  const [showDownload, setShowDownload] = useState(false);
  const [query, setQuery] = useState("");
  // table id -> the pending bill total (occupied) or null (free). Empty until it has loaded, and left
  // empty if it cannot load: the cards then simply show no status.
  const [occupancy, setOccupancy] = useState<Record<string, number | null>>({});

  // A call that is waiting shows even if the switch was off when this page was opened.
  const calls = useWaiterCalls();
  const showCalls = tables.length > 0 && (waiterCallsOn || calls.length > 0);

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

  const handleAddTable = () => {
    setShowNewTable(true);
  };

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
          tables.length > 0 ? (
            <>
              {/* Search, once there are enough tables to need it: beside the buttons, like Find table on Orders */}
              {showSearch && (
                <div className="relative w-full sm:w-56">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    type="text"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search tables"
                    aria-label="Search tables"
                    className="h-11 pl-9 pr-9 md:h-9 coarse:h-11"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      aria-label="Clear search"
                      className="absolute right-0 top-1/2 flex h-11 w-11 md:h-9 md:w-9 coarse:h-11 coarse:w-11 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}
              {/* The QR card tools in one menu, each with a line on what it does, and how QR cards work under them. Not
                  modal, so the dialog it opens can take the focus. */}
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline">
                    <QrCode className="h-4 w-4" />
                    QR cards
                    <ChevronDown className="h-4 w-4 text-muted-foreground" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" sideOffset={6} className="w-80 p-1.5">
                  {canCustomizeQrCard && (
                    <DropdownMenuItem onSelect={() => setShowQrEditor(true)} className="items-start gap-3 rounded-md p-2.5">
                      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary-ink">
                        <Palette className="h-4 w-4" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">Customize QR card</span>
                        <span className="block text-xs text-muted-foreground">Your logo and colours on every card</span>
                      </span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={() => setShowDownload(true)} className="items-start gap-3 rounded-md p-2.5">
                    <span className="grid size-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary-ink">
                      <Download className="h-4 w-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">Download QR cards</span>
                      <span className="block text-xs text-muted-foreground">One table or all of them, ready to print</span>
                    </span>
                  </DropdownMenuItem>
                  {/* How it works, in three short steps under the actions: not an item, so it is read, not chosen */}
                  <div className="mt-1.5 rounded-md bg-muted/60 px-3 py-2.5">
                    <p className="mb-1.5 text-xs font-semibold text-foreground">How QR cards work</p>
                    <ol className="space-y-1 text-xs text-muted-foreground">
                      {["Download a card for each table", "Print it and place it on its table", "Guests scan it to open your menu"].map(
                        (step, i) => (
                          <li key={step} className="flex items-center gap-2">
                            <span className="grid size-4 shrink-0 place-items-center rounded-full bg-background text-[0.625rem] font-semibold text-primary-ink">
                              {i + 1}
                            </span>
                            {step}
                          </li>
                        ),
                      )}
                    </ol>
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button variant="default" onClick={handleAddTable}>
                <Plus className="h-4 w-4" />
                Add table
              </Button>
            </>
          ) : null
        }
      />

      {openBills && <SettleOpenBills open={openBills} />}

      <div className={showCalls ? "grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem] xl:gap-4 2xl:grid-cols-[minmax(0,1fr)_22rem]" : undefined}>
        {/* First, so on a small screen a call is above the tables; from 1280px it is the column on the right. */}
        {showCalls && <WaiterCallsPanel />}
        <div className="min-w-0 space-y-6">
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
              <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]">
                {group.items.map((table) => (
                  <TableCard
                    key={table.id}
                    table={table}
                    occupiedTotal={occupancy[table.id]}
                    onDelete={handleDeleteTable}
                    onEdit={setEditingTable}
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

      <TableFormDialog
        open={showNewTable || editingTable !== null}
        onOpenChange={(open) => {
          if (!open) {
            setShowNewTable(false);
            setEditingTable(null);
          }
        }}
        table={editingTable}
        onSaved={handleTableUpdate}
      />
      <DownloadQrDialog tables={tables} open={showDownload} onOpenChange={setShowDownload} />
      {canCustomizeQrCard ? <QrCardEditor open={showQrEditor} onOpenChange={setShowQrEditor} /> : null}
    </PageShell>
  );
}
