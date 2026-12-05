// app/super-admin-dashboard/activity/page.tsx
// The platform Activity log (docs/plans/audit-logging.md, 9.2): the super admin sees everything; a platform admin who was granted
// platform:audit.view sees the three decisions they may. Not found while AUDIT_LOG_UI_ENABLED is off.
import { notFound, redirect } from "next/navigation";
import { getPlatformActivity } from "@/lib/actions/audit/actions";
import { ActivityView } from "@/components/audit/ActivityView";
import { isAuditUiEnabled } from "@/lib/audit/flag";
import { homeAfterRefusal } from "@/lib/auth/refusal";
import { PLATFORM_HOME } from "@/lib/auth/routing";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function ActivityPage({ searchParams }: { searchParams: SearchParams }) {
  // Read the request first: that makes the page dynamic, so the flag is read when it is asked for, not once at build time.
  const params = await searchParams;
  if (!isAuditUiEnabled()) notFound();
  const result = await getPlatformActivity(params).catch(() => null);
  if (!result) redirect(PLATFORM_HOME);

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 pb-10 sm:px-6">
      <div>
        <h1 className="text-2xl font-semibold">Activity</h1>
        <p className="text-sm text-muted-foreground">What was decided and changed across the platform and its restaurants, newest first.</p>
      </div>
      {result.success ? (
        <ActivityView activity={result.activity} mode="platform" basePath="/super-admin-dashboard/activity" />
      ) : result.error === "Could not load activity" || result.error === "That page is no longer available" ? (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          Could not load activity
        </div>
      ) : (
        redirect(homeAfterRefusal(PLATFORM_HOME, result.error))
      )}
    </div>
  );
}
