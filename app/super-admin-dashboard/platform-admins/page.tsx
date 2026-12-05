// app/super-admin-dashboard/platform-admins/page.tsx
import { redirect } from "next/navigation";
import AdminInvitesPanel from "@/components/invites/AdminInvitesPanel";
import { getPlatformAdmins, removePlatformAdmin } from "@/lib/actions/invites/actions";
import { homeAfterRefusal } from "@/lib/auth/refusal";
import { PLATFORM_HOME } from "@/lib/auth/routing";

// Inviting and removing platform admins. Only the super admin: the permission that opens it is never grantable.
export default async function PlatformAdminsPage() {
  const result = await getPlatformAdmins().catch(() => null);
  if (!result?.success) redirect(homeAfterRefusal(PLATFORM_HOME, result?.error));
  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 px-4 pb-10 sm:px-6">
      <div>
        <h1 className="text-2xl font-semibold">Platform admins</h1>
        <p className="text-sm text-muted-foreground">Invite people to review signups and manage restaurants.</p>
      </div>
      <AdminInvitesPanel noun="platform admin" endpoint="/api/invites/platform-admin" view={result.view} remove={removePlatformAdmin} />
    </div>
  );
}
