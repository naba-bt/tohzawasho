// components/super-admin-nav/super-admin-sidebar.tsx
"use client";

import type * as React from "react";
import { Shield, Building2, UserCheck, BarChart3, UserCog, ShieldCheck, Users, KeyRound, History } from "lucide-react";

import { useAuthProfile } from "@/components/AuthProvider";
import { can } from "@/lib/auth/permissions";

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
  ...props
}: React.ComponentProps<typeof Sidebar>) {
  const { profile } = useAuthProfile();
  const items = data.navMain.filter((item) => !("needs" in item && item.needs) || can(profile?.role, item.needs));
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
