// app/owner-dashboard/order/page.tsx
import { getOrderPageBootstrap } from "@/lib/actions/order/actions";
import OrderClient from "./order-client";

// Loads the tables, their open orders and the tax defaults on the server so the page
// arrives filled in. If that fails the client falls back to fetching them itself.
// Realtime updates, the focus refresh and the 30 s reconciliation are unchanged.
export default async function OrderPage() {
  const result = await getOrderPageBootstrap().catch(() => null);
  return (
    <OrderClient
      initialData={
        result?.success
          ? {
              tables: result.tables ?? [],
              gstRate: result.taxSettings?.gst_rate ?? 0,
              serviceChargeRate: result.taxSettings?.service_charge_rate ?? 0,
            }
          : null
      }
    />
  );
}
