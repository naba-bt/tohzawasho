// app/owner-dashboard/tables/page.tsx
import { getTables } from "@/lib/actions/table/actions";
import { getCurrentUserContext } from "@/lib/auth/business";
import { requirePagePermission } from "@/lib/auth/page-guard";
import { OWNER_ONLY } from "@/lib/auth/roles";
import TablesClient from "./tables-client";

// Loads the tables on the server so they arrive with the page. If that fails the
// client falls back to fetching them itself (and shows the usual retry on error).
export default async function TablesPage() {
  await requirePagePermission("table:manage");
  const [result, context] = await Promise.all([
    getTables().catch(() => null),
    getCurrentUserContext().catch(() => null),
  ]);
  // Only the owner may change how the printed QR card looks; the server refuses anyone else too.
  const canCustomizeQrCard = !!context?.role && (OWNER_ONLY as readonly string[]).includes(context.role);
  return (
    <TablesClient
      initialTables={result?.success && result.tables ? result.tables : null}
      canCustomizeQrCard={canCustomizeQrCard}
    />
  );
}
