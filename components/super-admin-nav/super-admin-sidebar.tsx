// components/super-admin-nav/super-admin-sidebar.tsx
"use client";

import type * as React from "react";
import { Shield, Building2, UserCheck, BarChart3, UserCog, ShieldCheck, Users, KeyRound, History, CreditCard } from "lucide-react";

import { useAuthProfile } from "@/components/AuthProvider";
import { shows } from "@/lib/auth/permissions";

import { SuperAdminNavMain } from "./super-admin-nav-main";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@/components/ui/sidebar";
import { SuperAdminNavUser } from "./super-admin-nav-user";

// Super Admin navigation data
const data = {
  user: {
    name: "Super Admin",
    email: "admin@tohzawasho.com",
    avatar: "/avatars/admin.jpg",
  },
  navMain: [
    {
      title: "Dashboard",
      url: "/super-admin-dashboard/dashboard",
      icon: BarChart3,
      isActive: true,
    },
    {
      title: "Pending Registrations",
      url: "/super-admin-dashboard/pending-registrations",
      icon: UserCheck,
    },
    {
      title: "Restaurants",
      url: "/super-admin-dashboard/restaurants",
      icon: Building2,
    },
    {
      title: "Billing",
      url: "/super-admin-dashboard/billing",
      icon: CreditCard,
      needs: "platform:billing.view" as const,
    },
    {
      title: "Permissions",
      url: "/super-admin-dashboard/permissions",
      icon: ShieldCheck,
      // Only for whoever holds the permission that opens the page (the super admin).
      needs: "platform:permissions.delegate" as const,
    },
    {
      title: "Platform admins",
      url: "/super-admin-dashboard/platform-admins",
      icon: Users,
      // Only for whoever may invite and remove them (the super admin).
      needs: "platform-admin:manage" as const,
    },
    {
      title: "Account history",
      url: "/super-admin-dashboard/account-history",
      icon: History,
      // Who changed which account, across every restaurant (the super admin).
      needs: "platform:account-audit.view" as const,
      // Replaced by Activity once the Activity pages are switched on (docs/plans/audit-logging.md, 9.4).
      until: "activity" as const,
    },
    {
      title: "Activity",
      url: "/super-admin-dashboard/activity",
      icon: History,
      // The super admin, and a platform admin who was granted platform:audit.view.
      needs: "platform:audit.view" as const,
      only: "activity" as const,
    },
    {
      title: "Sign-in methods",
      url: "/super-admin-dashboard/sign-in-methods",
      icon: KeyRound,
      needs: "platform:signin-rollout.view" as const,
    },
    {
      title: "Account",
      url: "/super-admin-dashboard/account",
      icon: UserCog,
    },
  ],
};

export function SuperAdminSidebar({
  activityEnabled = false,
  billingAttention = 0,
  ...props
}: React.ComponentProps<typeof Sidebar> & { activityEnabled?: boolean; /** Restaurants whose subscription needs a look. */ billingAttention?: number }) {
  const { profile } = useAuthProfile();
  // Filter on what the person may do now (defaults plus grants, from the profile), not on the role's defaults alone: a platform
  // admin who was granted platform:audit.view must see the link. The page and its action check again on the server.
  const shown = data.navMain.filter((item) => {
    if ("only" in item && item.only === "activity" && !activityEnabled) return false;
    if ("until" in item && item.until === "activity" && activityEnabled) return false;
    return !("needs" in item && item.needs) || shows(profile?.role, profile?.permissions, item.needs);
  });
  const items = shown.map((item) =>
    item.title === "Billing" ? { ...item, badge: { count: billingAttention, what: "restaurants with a payment or a change of plan coming" } } : item,
  );
  return (
    <Sidebar className="bg-background" collapsible="icon" {...props}>
      <SidebarHeader>
        <div className="flex items-center gap-3 px-2 py-2 group-data-[collapsible=icon]:justify-center">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-red-600 text-white p-2">
            <Shield className="h-6 w-6" />
          </div>
          <div className="flex flex-col group-data-[collapsible=icon]:hidden">
            <span className="text-lg font-bold leading-none text-red-600">
              Super Admin
            </span>
            <span className="text-xs text-muted-foreground">
              System Management
            </span>
          </div>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SuperAdminNavMain items={items} />
      </SidebarContent>
      <SidebarFooter>
        <SuperAdminNavUser user={data.user} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
