import { Banknote, Clock, Receipt, ShoppingCart } from "lucide-react";
import type { ReactNode } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { formatCurrency, formatHour12, formatWholeNumber } from "./format";
import { RollingNumber } from "./rolling-number";
import type { LoadedAnalytics } from "./types";

function Kpi({
  label,
  icon,
  children,
  caption,
}: {
  label: string;
  icon: ReactNode;
  children: ReactNode;
  caption: string;
}) {
  return (
    <Card>
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium text-muted-foreground">{label}</p>
          <span className="text-muted-foreground" aria-hidden="true">
            {icon}
          </span>
        </div>
        <p className="mt-2 text-xl font-semibold tracking-tight sm:text-2xl">{children}</p>
        <p className="mt-1 truncate text-xs text-muted-foreground">{caption}</p>
      </CardContent>
    </Card>
  );
}

// The four numbers an owner checks first: how much came in, how many orders, what a bill averages, and when
// it was busiest. The previous period's figures are not part of the analytics response, so no comparison is
// shown. GST and service charge sit in their own quieter row, because they are collected for the tax office
// and staff, not earned.
export function KpiCards({ data, periodLabel }: { data: LoadedAnalytics; periodLabel: string }) {
  const revenue = data.revenue.current_period_revenue ?? 0;
  const orders = data.revenue.current_period_orders ?? 0;
  const average = orders > 0 ? revenue / orders : 0;
  const gst = data.revenue.current_period_gst ?? 0;
  const service = data.revenue.current_period_service_charge ?? 0;

  const busiest = [...data.peakHours]
    .filter((h) => h.order_count > 0)
    .sort((a, b) => b.order_count - a.order_count || a.hour - b.hour)[0];

  return (
    <section aria-label="Key numbers" className="space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <Kpi label="Revenue" icon={<Banknote className="h-4 w-4" />} caption={periodLabel}>
          <RollingNumber value={revenue} formatter={formatCurrency} />
        </Kpi>
        <Kpi label="Orders" icon={<ShoppingCart className="h-4 w-4" />} caption={periodLabel}>
          <RollingNumber value={orders} formatter={formatWholeNumber} />
        </Kpi>
        <Kpi label="Average bill" icon={<Receipt className="h-4 w-4" />} caption="Revenue per order">
          <RollingNumber value={average} formatter={formatCurrency} />
        </Kpi>
        <Kpi
          label="Busiest hour"
          icon={<Clock className="h-4 w-4" />}
          caption={busiest ? `${busiest.order_count} order${busiest.order_count === 1 ? "" : "s"}` : "No orders yet"}
        >
          {busiest ? formatHour12(busiest.hour) : "None yet"}
        </Kpi>
      </div>

      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 px-1 text-sm text-muted-foreground">
        <p className="font-medium">Collected for tax</p>
        <p>
          GST{" "}
          <span className="font-medium text-foreground">
            <RollingNumber value={gst} formatter={formatCurrency} />
          </span>
        </p>
        <p>
          Service charge{" "}
          <span className="font-medium text-foreground">
            <RollingNumber value={service} formatter={formatCurrency} />
          </span>
        </p>
      </div>
    </section>
  );
}
