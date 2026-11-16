// app/owner-dashboard/employee/page.tsx
import { getWaiters } from "@/lib/actions/employee/actions";
import { creatableStaffRoles } from "@/lib/auth/roles";
import EmployeeClient from "./employee-client";

// Loads the staff list on the server so it arrives with the page. If that fails the
// client falls back to fetching it itself (and shows the usual retry on error).
export default async function EmployeePage() {
  const result = await getWaiters().catch(() => null);
  return (
    <EmployeeClient
      initialWaiters={result?.success && result.waiters ? result.waiters : null}
      creatableRoles={creatableStaffRoles()}
    />
  );
}
