// app/super-admin-dashboard/permissions/page.tsx
import { redirect } from "next/navigation";
import RoleGrantsPanel from "@/components/permissions/RoleGrantsPanel";
import { isDelegationEnabled } from "@/lib/auth/permissions";
import { homeAfterRefusal } from "@/lib/auth/refusal";
import { PLATFORM_HOME } from "@/lib/auth/routing";
import { requirePermission } from "@/lib/auth/roles";

// What platform admins may do beyond their usual work. Only the super admin sees it: the permission that opens it is
// never grantable, so a platform admin can neither reach this page nor change anything on it.
export default async function SuperAdminPermissionsPage() {
  const access = await requirePermission("platform:permissions.delegate").catch(() => null);
  if (!access?.ok) redirect(homeAfterRefusal(PLATFORM_HOME, access?.error));
  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 px-4 pb-10 sm:px-6">
      <div>
        <h1 className="text-2xl font-semibold">Permissions</h1>
        <p className="text-sm text-muted-foreground">What platform admins can do beyond their usual work.</p>
      </div>
      {isDelegationEnabled() ? (
        <RoleGrantsPanel scope="platform" />
      ) : (
        <p className="text-sm text-muted-foreground">Extra permissions are not turned on yet.</p>
      )}
    </div>
  );
}
