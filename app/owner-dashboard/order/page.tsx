"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import TableAccordionList from "@/components/order/TableAccordionList";
import TableGridView from "@/components/order/TableGridView";
import AddOrderPanel from "@/components/order/AddOrderPanel";
import { getTablesWithOrderStatus } from "@/lib/actions/order/actions";
import { getTaxSettings } from "@/lib/actions/settings/actions";
import { Order, OrderRole, TableWithOrder } from "@/lib/types/order";
import { OrderLoading } from "@/components/ui/dashboard-loading";
import { OrderError } from "@/components/ui/dashboard-error";
import { useAuth } from "@/components/AuthProvider";

type ActivePanel = {
  mode: "add";
  tableId: string;
  tableNumber: string;
  existingOrder?: Order;
} | null;

export default function OrderPage() {
  const { profile } = useAuth();
  // Derive a safe role — kitchen/waiter/owner. Defaults to owner if profile not
  // yet loaded (brief flash is fine; buttons are protected by role check anyway).
  const role: OrderRole =
    (profile?.role as OrderRole | undefined) ?? "restaurant-owner";
  const [tables, setTables] = useState<TableWithOrder[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activePanel, setActivePanel] = useState<ActivePanel>(null);
  const [defaultGstRate, setDefaultGstRate] = useState(0);
  const [defaultServiceChargeRate, setDefaultServiceChargeRate] = useState(0);

  const fetchData = useCallback(async () => {
    try {
      setError(null);
      const [tablesResult, taxResult] = await Promise.all([
        getTablesWithOrderStatus(),
        getTaxSettings(),
      ]);

      if (tablesResult.success && tablesResult.tables) {
        setTables(tablesResult.tables);
      } else {
        setError(tablesResult.error ?? "Failed to fetch tables");
      }

      if (taxResult.success && taxResult.data) {
        setDefaultGstRate(taxResult.data.gst_rate);
        setDefaultServiceChargeRate(taxResult.data.service_charge_rate);
      }
    } catch {
      setError("Failed to load data");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleOrderPlaced = useCallback(() => {
    setActivePanel(null);
    setIsLoading(true);
    fetchData();
  }, [fetchData]);

  const handleTablePaid = useCallback(() => {
    setIsLoading(true);
    fetchData();
  }, [fetchData]);

  if (isLoading) return <OrderLoading />;
  if (error) return <OrderError message={error} onRetry={fetchData} />;

  // Already sorted by the server action (occupied by created_at asc, empty by table_number)
  const sortedTables = tables;

  return (
    <div className="p-6 space-y-6">
      {/* Persistent page header — same position/size as loading state */}
      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-3xl font-bold tracking-tight">
              Order Management
            </h1>
          </div>
          <p className="text-muted-foreground">
            {activePanel
              ? "Adding order"
              : `${tables.filter((t) => t.active_order).length} of ${
                  tables.length
                } table${tables.length !== 1 ? "s" : ""} occupied`}
          </p>
        </div>
        {!activePanel && (
          <button
            onClick={() => {
              setIsLoading(true);
              fetchData();
            }}
            className="p-2 rounded-md hover:bg-muted transition-colors mt-1"
            aria-label="Refresh"
          >
            <RefreshCw className="h-4 w-4 text-muted-foreground" />
          </button>
        )}
      </div>

      {/* Content */}
      <div className={activePanel ? "max-w-2xl mx-auto" : ""}>
        {activePanel && role !== "kitchen" ? (
          <AddOrderPanel
            tableId={activePanel.tableId}
            tableNumber={activePanel.tableNumber}
            existingOrder={activePanel.existingOrder}
            defaultGstRate={defaultGstRate}
            defaultServiceChargeRate={defaultServiceChargeRate}
            onBack={() => setActivePanel(null)}
            onOrderPlaced={handleOrderPlaced}
          />
        ) : (
          <>
            {/* Mobile: accordion list */}
            <div className="md:hidden max-w-2xl">
              <TableAccordionList
                tables={sortedTables}
                role={role}
                onAddOrder={(tableId, tableNumber) =>
                  setActivePanel({ mode: "add", tableId, tableNumber })
                }
                onEditOrder={(tableId, tableNumber, order) =>
                  setActivePanel({
                    mode: "add",
                    tableId,
                    tableNumber,
                    existingOrder: order,
                  })
                }
                onTablePaid={handleTablePaid}
              />
            </div>

            {/* Desktop: kanban grid */}
            <div className="hidden md:block">
              <TableGridView
                tables={sortedTables}
                role={role}
                onAddOrder={(tableId, tableNumber) =>
                  setActivePanel({ mode: "add", tableId, tableNumber })
                }
                onEditOrder={(tableId, tableNumber, order) =>
                  setActivePanel({
                    mode: "add",
                    tableId,
                    tableNumber,
                    existingOrder: order,
                  })
                }
                onTablePaid={handleTablePaid}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
