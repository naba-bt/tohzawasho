// app/owner-dashboard/dashboard/page.tsx
import { getCurrentUserBusinessId } from "@/lib/auth/business";
import { requirePagePermission } from "@/lib/auth/page-guard";
import { getDayCard } from "@/lib/actions/day/actions";
import { loadDashboardAnalytics } from "@/lib/analytics/dashboard-data";
import DashboardClient from "./dashboard-client";

// Renders today's numbers on the server so they arrive with the page. Switching the
// period and live updates still go through /api/analytics/dashboard in the browser.
export default async function DashboardPage() {
  await requirePagePermission("analytics:view"); // the owner by default; a restaurant admin or a waiter only when the owner allowed it
  const [businessId, initial, day] = await Promise.all([
    getCurrentUserBusinessId(),
    loadDashboardAnalytics({ period: "daily", include_current: true }, 5).catch(
      () => null,
    ),
    getDayCard().catch(() => null),
  ]);

  return (
    <DashboardClient
      businessId={businessId}
      initialData={initial?.success ? initial.data : null}
      initialDay={day?.success ? (day.card ?? null) : null}
    />
  );
}
