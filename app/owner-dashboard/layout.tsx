// Replace the entire app/owner-dashboard/layout.tsx file
import React from "react";
import type { Metadata, Viewport } from "next";
import { AppSidebar } from "@/components/owner-nav/app-sidebar";
import { Breadcrumbs } from "@/components/breadcrumbs";
import UpdateNotice from "@/components/staff/UpdateNotice";
import { AlertsBell } from "@/components/staff/AlertsBell";
import { GoogleLinkBanner } from "@/components/account/GoogleLinkBanner";
import { SoundBar } from "@/components/staff/SoundBar";
import { StaffAlertsProvider } from "@/components/staff/StaffAlerts";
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
  icons: { apple: "/staff/apple-touch-icon.png" },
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

// The alert centre wraps every staff page, so new orders and requests ring and are counted wherever the person is
// (components/staff/StaffAlerts.tsx); the bell and the "Sound is off" line are its only marks on the screen.
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <SidebarProvider>
      <StaffAlertsProvider>
        <UpdateNotice />
        <AppSidebar className="bg-background" />
        <SidebarInset>
          <header className="flex h-16 shrink-0 items-center gap-2 transition-[width,height] ease-linear group-has-[[data-collapsible=icon]]/sidebar-wrapper:h-12">
            <div className="flex min-w-0 flex-1 items-center gap-2 px-4">
              <SidebarTrigger className="-ml-2 h-11 w-11" />
              <Separator orientation="vertical" className="mr-2 h-4" />
              <Breadcrumbs />
            </div>
            <div className="shrink-0 pr-3">
              <AlertsBell />
            </div>
          </header>
          <SoundBar />
          <GoogleLinkBanner />
          {children}
        </SidebarInset>
      </StaffAlertsProvider>
    </SidebarProvider>
  );
}
