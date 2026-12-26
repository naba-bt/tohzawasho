// app/owner-dashboard/tables/page.tsx
import { getTables } from "@/lib/actions/table/actions";
import { getCurrentUserContext } from "@/lib/auth/business";
import { requirePagePermission } from "@/lib/auth/page-guard";
import { can } from "@/lib/auth/permissions";
import { pool } from "@/lib/db";
import { getOpenBills } from "@/lib/actions/subscription/actions";
import { waiterCallEnabled } from "@/lib/sessions/waiter-call";
import TablesClient from "./tables-client";

// Loads the tables on the server so they arrive with the page. If that fails the
// client falls back to fetching them itself (and shows the usual retry on error).
export default async function TablesPage() {
  await requirePagePermission("table:manage");
  const [result, context, openBills] = await Promise.all([
    getTables().catch(() => null),
    getCurrentUserContext().catch(() => null),
    getOpenBills().catch(() => null),
  ]);
  // Whether guests can call a waiter here. If it cannot be read the panel is left out until a call arrives.
  const waiterCallsOn = context?.businessId ? await waiterCallEnabled(pool, context.businessId).catch(() => false) : false;
  // Whoever holds `qr-card:edit` (the owner and a restaurant admin) may change how the printed QR card looks; the server refuses anyone else too.
  const canCustomizeQrCard = can(context?.role, "qr-card:edit");
  return (
    <TablesClient
      initialTables={result?.success && result.tables ? result.tables : null}
      canCustomizeQrCard={canCustomizeQrCard}
      waiterCallsOn={waiterCallsOn}
      openBills={openBills?.success ? openBills.data : null}
    />
  );
}
