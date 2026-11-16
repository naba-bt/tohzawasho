import { UtensilsCrossed } from "lucide-react";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@/components/ui/sidebar";
import { getSidebarData } from "@/lib/actions/user/actions";
import { NavMain } from "./nav-main";
import { NavUser } from "./nav-user";
import { StaffLogoutButton } from "./staff-logout-button";

// All possible nav items
const ownerNavItems = [
  { title: "Dashboard", url: "dashboard", icon: "BarChart3" as const },
  { title: "Menu Setup", url: "menu-setup", icon: "Utensils" as const },
  { title: "Tables", url: "tables", icon: "LayoutGrid" as const },
  { title: "Orders", url: "order", icon: "ClipboardList" as const },
  { title: "Transactions", url: "transactions", icon: "Receipt" as const },
  { title: "Staff", url: "employee", icon: "Users" as const },
];

const staffNavItems = [
  { title: "Orders", url: "order", icon: "ClipboardList" as const },
];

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
  const navItems = isStaff ? staffNavItems : ownerNavItems;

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
              <UtensilsCrossed className="h-6 w-6 text-primary" />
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
        <NavMain items={navItems} />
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
