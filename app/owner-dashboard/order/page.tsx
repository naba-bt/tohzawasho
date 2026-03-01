"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import TableAccordionList from "@/components/order/TableAccordionList";
import TableGridView from "@/components/order/TableGridView";
import AddOrderPanel from "@/components/order/AddOrderPanel";
import { getTablesWithOrderStatus } from "@/lib/actions/order/actions";
import { getTaxSettings } from "@/lib/actions/settings/actions";
import { Order, TableWithOrder } from "@/lib/types/order";
import { OrderLoading } from "@/components/ui/dashboard-loading";
import { OrderError } from "@/components/ui/dashboard-error";

type ActivePanel = {
  mode: "add";
  tableId: string;
  tableNumber: string;
  existingOrder?: Order;
} | null;

export default function OrderPage() {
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

  // Occupied tables first (ascending), then empty tables (ascending)
  const sortedTables = [...tables].sort((a, b) => {
    const aOccupied = !!a.active_order;
    const bOccupied = !!b.active_order;
    if (aOccupied !== bOccupied) return aOccupied ? -1 : 1;
    const aNum = parseInt(a.table_number, 10) || 0;
    const bNum = parseInt(b.table_number, 10) || 0;
    return aNum - bNum;
  });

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
        {activePanel ? (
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
