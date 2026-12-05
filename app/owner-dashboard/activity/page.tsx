// app/owner-dashboard/activity/page.tsx
// The restaurant Activity log (docs/plans/audit-logging.md, 9.3): the owner, or a restaurant admin who was granted audit:view.
// Not found while AUDIT_LOG_UI_ENABLED is off. The restaurant is the signed-in user's own; nothing in the URL can change it.
import { notFound, redirect } from "next/navigation";
import { getRestaurantActivity } from "@/lib/actions/audit/actions";
import { ActivityView } from "@/components/audit/ActivityView";
import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { isAuditUiEnabled } from "@/lib/audit/flag";
import { homeAfterRefusal } from "@/lib/auth/refusal";
import { requirePagePermission } from "@/lib/auth/page-guard";

export default async function ActivityPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Read the request first: that makes the page dynamic, so the flag is read when it is asked for, not once at build time.
  const params = await searchParams;
  if (!isAuditUiEnabled()) notFound();
  await requirePagePermission("audit:view");
  const result = await getRestaurantActivity(params).catch(() => null);
  if (!result) redirect("/owner-dashboard/order");

  return (
    <PageShell>
      <PageHeader title="Activity" description="What changed in your restaurant, and who did it" />
      {result.success ? (
        <ActivityView activity={result.activity} mode="restaurant" basePath="/owner-dashboard/activity" />
      ) : result.error === "Could not load activity" || result.error === "That page is no longer available" ? (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          Could not load activity
        </div>
      ) : (
        redirect(homeAfterRefusal("/owner-dashboard/order", result.error))
      )}
    </PageShell>
  );
}
