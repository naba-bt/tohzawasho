// app/owner-dashboard/employee/page.tsx
import { getAccountHistory, getWaiters } from "@/lib/actions/employee/actions";
import { requirePlanForPage } from "@/lib/auth/page-guard";
import { creatableStaffRoles } from "@/lib/auth/roles";
import { AccountHistory } from "@/components/employee/AccountHistory";
import AdminInvitesPanel from "@/components/invites/AdminInvitesPanel";
import { getRestaurantAdmins, removeRestaurantAdmin } from "@/lib/actions/invites/actions";
import { isAdminRolesEnabled } from "@/lib/auth/permissions";
import EmployeeClient from "./employee-client";
import { confirmationState } from "@/lib/auth/reauth";
import { getSessionUser } from "@/lib/auth/session";
import { isAuditUiEnabled } from "@/lib/audit/flag";

// Loads the staff list on the server so it arrives with the page. If that fails the
// client falls back to fetching it itself (and shows the usual retry on error).
// The history of account changes is only for roles that may see it (the owner); for the others it is left out.
export default async function EmployeePage() {
  await requirePlanForPage("staff:manage");
  const [result, history, admins] = await Promise.all([
    getWaiters().catch(() => null),
    getAccountHistory().catch(() => null),
    getRestaurantAdmins().catch(() => null), // only the owner may manage admins; for anyone else this is a refusal and the section is left out
  ]);
  const user = await getSessionUser();
  const confirmation = user ? await confirmationState(user.id) : { mode: "password" as const, confirmed: false };
  return (
    <>
      <EmployeeClient
        confirmation={confirmation}
        initialWaiters={result?.success && result.waiters ? result.waiters : null}
        creatableRoles={creatableStaffRoles()}
      />
      {admins?.success && (isAdminRolesEnabled() || admins.view.admins.length > 0 || admins.view.invites.length > 0) ? (
        <AdminInvitesPanel noun="admin" endpoint="/api/invites/restaurant-admin" view={admins.view} remove={removeRestaurantAdmin} />
      ) : null}
      {history?.success && history.entries ? <AccountHistory entries={history.entries} activityHref={isAuditUiEnabled() ? "/owner-dashboard/activity?group=accounts" : undefined} /> : null}
    </>
  );
}
