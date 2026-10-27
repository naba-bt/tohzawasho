// app/owner-dashboard/dashboard/page.tsx
import { getCurrentUserBusinessId } from "@/lib/auth/business";
import { loadDashboardAnalytics } from "@/lib/analytics/dashboard-data";
import DashboardClient from "./dashboard-client";

// Renders today's numbers on the server so they arrive with the page. Switching the
// period and live updates still go through /api/analytics/dashboard in the browser.
export default async function DashboardPage() {
  const [businessId, initial] = await Promise.all([
    getCurrentUserBusinessId(),
    loadDashboardAnalytics({ period: "daily", include_current: true }, 5).catch(
      () => null,
    ),
  ]);

  return (
    <DashboardClient
      businessId={businessId}
      initialData={initial?.success ? initial.data : null}
    />
  );
}
