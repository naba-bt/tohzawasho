// app/owner-dashboard/tables/page.tsx
import { getTables } from "@/lib/actions/table/actions";
import TablesClient from "./tables-client";

// Loads the tables on the server so they arrive with the page. If that fails the
// client falls back to fetching them itself (and shows the usual retry on error).
export default async function TablesPage() {
  const result = await getTables().catch(() => null);
  return (
    <TablesClient
      initialTables={result?.success && result.tables ? result.tables : null}
    />
  );
}
