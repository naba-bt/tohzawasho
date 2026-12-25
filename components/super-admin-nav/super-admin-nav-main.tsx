// components/super-admin-nav/super-admin-nav-main.tsx
"use client";

import { type LucideIcon } from "lucide-react";
import { usePathname } from "next/navigation";
import Link from "next/link";

import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";

export function SuperAdminNavMain({
  items,
}: {
  items: {
    title: string;
    url: string;
    icon?: LucideIcon;
    isActive?: boolean;
    /** How many need a look; `what` says it for a screen reader. Not shown at 0. */
    badge?: { count: number; what: string };
    items?: {
      title: string;
      url: string;
    }[];
  }[];
}) {
  const pathname = usePathname();
  const { isMobile, setOpenMobile } = useSidebar();

  const isActiveLink = (url: string) => {
    return pathname === url || pathname.startsWith(url);
  };

  return (
    <SidebarGroup>
      <SidebarGroupLabel>Super Admin Panel</SidebarGroupLabel>
      <SidebarMenu>
        {items.map((item) => (
          <Link
            key={item.title}
            href={item.url}
            onClick={() => {
              if (isMobile) setOpenMobile(false);
            }}
          >
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip={item.title}
                isActive={isActiveLink(item.url)}
              >
                {item.icon && <item.icon />}
                <span>{item.title}</span>
              </SidebarMenuButton>
              {item.badge && item.badge.count > 0 && (
                <SidebarMenuBadge className="bg-primary-strong text-white peer-hover/menu-button:text-white peer-data-[active=true]/menu-button:text-white">
                  {item.badge.count}
                  <span className="sr-only"> {item.badge.what}</span>
                </SidebarMenuBadge>
              )}
            </SidebarMenuItem>
          </Link>
        ))}
      </SidebarMenu>
    </SidebarGroup>
  );
}
