import { businessTypeLabel } from "@/lib/business-types";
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
import { currentPlan } from "@/lib/auth/current-plan";
import { adminNavGroups, navForPlan, ownerNavGroups, staffNavGroups } from "@/lib/owner/pages";
import { NavMain } from "./nav-main";
import { NavUser } from "./nav-user";
import { SidebarBrand } from "./sidebar-brand";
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
  // Staff are only signed in on Premium, so the plan takes nothing from their list. If it cannot be read every link shows, and the pages decide.
  const plan = await currentPlan().catch(() => "premium" as const);
  const navGroups = isStaff ? staffGroups : navForPlan(sidebarData.role === "restaurant-admin" ? adminGroups : ownerNavGroups(activityEnabled), plan);

  const formatBusinessType = businessTypeLabel;

  return (
    <Sidebar collapsible="icon" {...props}>
      {/* Header Section - Business Info */}
      {/* The same height open or folded, so the icons below never move when the sidebar folds. */}
      <SidebarHeader className="h-[4.5rem] justify-center">
        {/* The logo, the name, and the button that folds the sidebar (it used to sit in the page's top bar). */}
        <SidebarBrand
          name={sidebarData.businessName}
          detail={formatBusinessType(sidebarData.businessType)}
          logo={
            <div className="flex h-10 w-10 items-center justify-center rounded-lg overflow-hidden shrink-0 bg-primary/10">
              {sidebarData.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={sidebarData.logoUrl}
                  alt={sidebarData.businessName}
                  className="h-full w-full object-cover"
                />
              ) : (
                <UtensilsCrossed className="h-6 w-6 text-primary-ink" aria-hidden="true" />
              )}
            </div>
          }
        />
      </SidebarHeader>

      {/* Navigation Content */}
      <SidebarContent>
        <NavMain groups={navGroups} />
      </SidebarContent>

      {/* Footer Section */}
      {/* Also one height: folded, the account button shrinks to its avatar, which stays centred where it was. */}
      <SidebarFooter className="min-h-16 justify-center">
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
