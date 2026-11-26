// Replace the entire app/owner-dashboard/layout.tsx file
import React from "react";
import { tabIcons } from "@/lib/brand-icons";
import type { Metadata, Viewport } from "next";
import { AppSidebar } from "@/components/owner-nav/app-sidebar";
import { Breadcrumbs } from "@/components/breadcrumbs";
import UpdateNotice from "@/components/staff/UpdateNotice";
import { Separator } from "@/components/ui/separator";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";

// The staff screens can be added to the phone's Home Screen (plan 9.5 rule 6). The manifest is linked only from
// here, so a customer's menu page never offers to install anything. It lives under /staff/ because the proxy
// serves static files without a session, which the browser needs to read it.
export const metadata: Metadata = {
  manifest: "/staff/manifest.json",
  // iPhones ignore most of the manifest: they use these to name the app and to open it without browser bars.
  appleWebApp: { capable: true, title: "TZS Staff", statusBarStyle: "default" },
  icons: { icon: tabIcons, apple: "/staff/apple-touch-icon.png" },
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

export const viewport: Viewport = { themeColor: "#FBFEF9" };

export const dynamic = "force-dynamic";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <SidebarProvider>
      <UpdateNotice />
      <AppSidebar className="bg-background" />
      <SidebarInset>
        <header className="flex h-16 shrink-0 items-center gap-2 transition-[width,height] ease-linear group-has-[[data-collapsible=icon]]/sidebar-wrapper:h-12">
          <div className="flex items-center gap-2 px-4">
            <SidebarTrigger className="-ml-2 h-11 w-11" />
            <Separator orientation="vertical" className="mr-2 h-4" />
            <Breadcrumbs />
          </div>
        </header>
        {children}
      </SidebarInset>
    </SidebarProvider>
  );
}
