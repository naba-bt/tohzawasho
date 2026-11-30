"use client";

import {
  BarChart3,
  BookOpen,
  ClipboardList,
  LayoutGrid,
  ListChecks,
  Receipt,
  Settings,
  Store,
  Users,
  Utensils,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { useStaffAlerts } from "@/components/staff/StaffAlerts";
import { OWNER_PAGES, type NavGroup } from "@/lib/owner/pages";

const iconMap: Record<string, LucideIcon> = {
  BarChart3,
  BookOpen,
  ClipboardList,
  LayoutGrid,
  ListChecks,
  Receipt,
  Settings,
  Store,
  Users,
  Utensils,
};

export function NavMain({ groups }: { groups: NavGroup[] }) {
  const pathname = usePathname();
  const { isMobile, setOpenMobile } = useSidebar();
  const current = pathname.split("/")[2];
  // What is waiting (components/staff/StaffAlerts.tsx) is counted on Orders, so it is seen from any page.
  const { count } = useStaffAlerts();

  return (
    <>
      {groups.map((group) => (
        <SidebarGroup key={group.label} className="px-2 py-1">
          <SidebarGroupLabel className="h-7">{group.label}</SidebarGroupLabel>
          <SidebarMenu>
            {group.items.map((key) => {
              const page = OWNER_PAGES[key];
              const Icon = iconMap[page.icon];
              return (
                <SidebarMenuItem key={key}>
                  <SidebarMenuButton asChild tooltip={page.title} isActive={current === key}>
                    <Link
                      href={`/owner-dashboard/${key}`}
                      aria-current={current === key ? "page" : undefined}
                      onClick={() => {
                        if (isMobile) setOpenMobile(false);
                      }}
                    >
                      {Icon && <Icon />}
                      <span>{page.title}</span>
                    </Link>
                  </SidebarMenuButton>
                  {key === "order" && count > 0 && (
                    <SidebarMenuBadge className="rounded-full bg-primary-strong text-white peer-hover/menu-button:text-white peer-data-[active=true]/menu-button:text-white">
                      <span aria-hidden>{count > 99 ? "99+" : count}</span>
                      <span className="sr-only">{count} waiting</span>
                    </SidebarMenuBadge>
                  )}
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarGroup>
      ))}
    </>
  );
}
