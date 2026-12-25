// app/owner-dashboard/order/page.tsx
import { getOrderPageBootstrap } from "@/lib/actions/order/actions";
import { getCurrentUserContext } from "@/lib/auth/business";
import { requirePlanForPage } from "@/lib/auth/page-guard";
import StationScreen from "@/components/station/StationScreen";
import { takeawayEnabled } from "@/lib/billing/switches";
import OrderClient from "./order-client";

// Loads the tables and their open orders on the server so the page arrives filled in. If that
// fails the client falls back to fetching them itself. (GST and service charge are not sent to
// the page: the server reads them from the restaurant's settings when an order is saved.)
// Realtime updates, the focus refresh and the 30 s reconciliation are unchanged.
//
// Kitchen and bar staff get their station's queue instead of the table list (plan 9.2). The role is
// only read here to pick the screen; every action the screen calls re-checks it on the server.
export default async function OrderPage() {
  await requirePlanForPage("order:view");
  const context = await getCurrentUserContext().catch(() => null);
  if (context?.role === "kitchen" || context?.role === "bar") {
    return <StationScreen station={context.role} businessId={context.businessId} />;
  }

  const result = await getOrderPageBootstrap().catch(() => null);
  return (
    <OrderClient
      initialRole={context?.role ?? null}
      takeawayEnabled={takeawayEnabled()}
      initialData={
        result?.success
          ? { tables: result.tables ?? [] }
          : null
      }
    />
  );
}
