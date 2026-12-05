import { UtensilsCrossed } from "lucide-react";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@/components/ui/sidebar";
import { getSidebarData } from "@/lib/actions/user/actions";
import { getEffectivePermissions } from "@/lib/auth/roles";
import { isAuditUiEnabled } from "@/lib/audit/flag";
import { adminNavGroups, ownerNavGroups, staffNavGroups } from "@/lib/owner/pages";
import { NavMain } from "./nav-main";
import { NavUser } from "./nav-user";
import { StaffLogoutButton } from "./staff-logout-button";

export async function AppSidebar({
  ...props
}: React.ComponentProps<typeof Sidebar>) {
  const sidebarResult = await getSidebarData();

  // Fallback data for error cases
  const fallbackData = {
    businessName: "Your Business",
    businessType: "Restaurant",
    logoUrl: undefined,
    email: "user@example.com",
    initials: "YB",
    role: "restaurant-owner",
    username: undefined as string | undefined,
  };

  const sidebarData = sidebarResult.success
    ? sidebarResult.data!
    : fallbackData;

  const isStaff =
    sidebarData.role === "waiter" ||
    sidebarData.role === "kitchen" ||
    sidebarData.role === "bar";
  // A waiter also gets the pages the owner has opened to them (only a granted permission adds anything).
  const staffGroups = isStaff ? staffNavGroups((await getEffectivePermissions().catch(() => null))?.permissions) : [];
  const activityEnabled = isAuditUiEnabled();
  // An admin's sidebar depends on what the owner granted (Activity is delegable), so it reads the effective permissions like staff do.
  const adminGroups =
    sidebarData.role === "restaurant-admin" ? adminNavGroups((await getEffectivePermissions().catch(() => null))?.permissions, activityEnabled) : [];
  const navGroups = isStaff ? staffGroups : sidebarData.role === "restaurant-admin" ? adminGroups : ownerNavGroups(activityEnabled);

  const formatBusinessType = (type: string): string =>
    type
      .split(/[-_]/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");

  return (
    <Sidebar className="bg-background" collapsible="icon" {...props}>
      {/* Header Section - Business Info */}
      <SidebarHeader>
        <div className="flex items-center gap-3 px-2 py-2 group-data-[collapsible=icon]:justify-center">
          {/* Business Logo */}
          <div className="flex h-12 w-12 items-center justify-center rounded-lg overflow-hidden shrink-0 bg-primary/10">
            {sidebarData.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={sidebarData.logoUrl}
                alt={sidebarData.businessName}
                className="h-full w-full object-cover"
              />
            ) : (
              <UtensilsCrossed className="h-6 w-6 text-primary-ink" />
            )}
          </div>

          {/* Business Name and Type */}
          <div className="flex flex-col group-data-[collapsible=icon]:hidden">
            <span className="text-lg font-bold leading-none">
              {sidebarData.businessName}
            </span>
            <span className="text-xs text-muted-foreground">
              {formatBusinessType(sidebarData.businessType)}
            </span>
          </div>
        </div>
      </SidebarHeader>

      {/* Navigation Content */}
      <SidebarContent>
        <NavMain groups={navGroups} />
      </SidebarContent>

      {/* Footer Section */}
      <SidebarFooter>
        {isStaff ? (
          <StaffLogoutButton
            username={sidebarData.username}
            role={sidebarData.role}
          />
        ) : (
          <NavUser
            user={{
              name: sidebarData.businessName,
              email: sidebarData.email,
              avatar: "",
              initials: sidebarData.initials,
            }}
          />
        )}
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
