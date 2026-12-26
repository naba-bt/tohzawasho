"use client";

import {
  BarChart3,
  BookOpen,
  ClipboardList,
  CreditCard,
  History,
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
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { OWNER_PAGES, type NavGroup } from "@/lib/owner/pages";

const iconMap: Record<string, LucideIcon> = {
  BarChart3,
  BookOpen,
  ClipboardList,
  CreditCard,
  History,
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

  return (
    <>
      {groups.map((group) => (
        <SidebarGroup key={group.label} className="px-2 py-1">
          {/* Folded to icons, the label fades out but keeps its space, so no icon moves when the sidebar folds or
              opens; the gap still separates the groups. */}
          <SidebarGroupLabel className="h-7 group-data-[collapsible=icon]:mt-0">{group.label}</SidebarGroupLabel>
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
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarGroup>
      ))}
    </>
  );
}
