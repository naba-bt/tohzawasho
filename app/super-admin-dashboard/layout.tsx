// app/super-admin-dashboard/layout.tsx
import React, { Suspense } from "react";
import type { Metadata } from "next";
import { SuperAdminSidebar } from "@/components/super-admin-nav/super-admin-sidebar";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { Separator } from "@/components/ui/separator";
import ProtectedRoute from "@/components/ProtectedRoute";
import NoAccessNotice from "@/components/errors/NoAccessNotice";
import { GoogleLinkBanner } from "@/components/account/GoogleLinkBanner";
import { PLATFORM_ROLES } from "@/lib/auth/routing";
import { isAuditUiEnabled } from "@/lib/audit/flag";
import { getSubscriptionAttention } from "@/lib/actions/billing/actions";

import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";

// The sidebar's Activity link depends on a server-side flag (AUDIT_LOG_UI_ENABLED). A static page would freeze the build-time value
// in the page, so every page under this layout is rendered on request. These are staff pages behind a login; none relies on prerendering.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
    },
  },
};

export default async function SuperAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const billingAttention = await getSubscriptionAttention();
  return (
    <ProtectedRoute allowedRoles={PLATFORM_ROLES}>
      <SidebarProvider>
        {/* A client component cannot read the server-only flag, so it is evaluated here and passed down. */}
        <SuperAdminSidebar className="bg-background" activityEnabled={isAuditUiEnabled()} billingAttention={billingAttention} />
        <SidebarInset>
          <header className="flex h-16 shrink-0 items-center gap-2 transition-[width,height] ease-linear group-has-[[data-collapsible=icon]]/sidebar-wrapper:h-12">
            <div className="flex items-center gap-2 px-4">
              <SidebarTrigger className="-ml-1" />
              <Separator orientation="vertical" className="mr-2 h-4" />
              <Breadcrumbs />
            </div>
          </header>
          <Suspense fallback={null}>
            <NoAccessNotice />
          </Suspense>
          <GoogleLinkBanner />
          {children}
        </SidebarInset>
      </SidebarProvider>
    </ProtectedRoute>
  );
}
