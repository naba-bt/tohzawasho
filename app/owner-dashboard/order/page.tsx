// app/owner-dashboard/order/page.tsx
import { getOrderPageBootstrap } from "@/lib/actions/order/actions";
import OrderClient from "./order-client";

// Loads the tables and their open orders on the server so the page arrives filled in. If that
// fails the client falls back to fetching them itself. (GST and service charge are not sent to
// the page: the server reads them from the restaurant's settings when an order is saved.)
// Realtime updates, the focus refresh and the 30 s reconciliation are unchanged.
export default async function OrderPage() {
  const result = await getOrderPageBootstrap().catch(() => null);
  return (
    <OrderClient
      initialData={
        result?.success
          ? { tables: result.tables ?? [] }
          : null
      }
    />
  );
}
