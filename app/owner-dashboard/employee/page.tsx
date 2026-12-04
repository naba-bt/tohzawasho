// app/owner-dashboard/employee/page.tsx
import { getAccountHistory, getWaiters } from "@/lib/actions/employee/actions";
import { creatableStaffRoles } from "@/lib/auth/roles";
import { AccountHistory } from "@/components/employee/AccountHistory";
import EmployeeClient from "./employee-client";

// Loads the staff list on the server so it arrives with the page. If that fails the
// client falls back to fetching it itself (and shows the usual retry on error).
// The history of account changes is only for roles that may see it (the owner); for the others it is left out.
export default async function EmployeePage() {
  const [result, history] = await Promise.all([getWaiters().catch(() => null), getAccountHistory().catch(() => null)]);
  return (
    <>
      <EmployeeClient
        initialWaiters={result?.success && result.waiters ? result.waiters : null}
        creatableRoles={creatableStaffRoles()}
      />
      {history?.success && history.entries ? <AccountHistory entries={history.entries} /> : null}
    </>
  );
}
