// Replace the entire app/owner-dashboard/layout.tsx file
import React, { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import { AppSidebar } from "@/components/owner-nav/app-sidebar";
import NoAccessNotice from "@/components/errors/NoAccessNotice";
import UpdateNotice from "@/components/staff/UpdateNotice";
import { AlertsBell } from "@/components/staff/AlertsBell";
import { GoogleLinkBanner } from "@/components/account/GoogleLinkBanner";
import { BillingReminder } from "@/components/billing/BillingBanner";
import { PinnedBell } from "@/components/owner-nav/pinned-bell";
import { SoundBar } from "@/components/staff/SoundBar";
import StationBar from "@/components/station/StationBar";
import { getSidebarData } from "@/lib/actions/user/actions";
import { currentPlan } from "@/lib/auth/current-plan";
import { isRestaurantManagerRole } from "@/lib/auth/routing";
import { readBanner } from "@/lib/plans/banner";
import { TabletSidebarDefault } from "@/components/owner-nav/tablet-sidebar";
import { StaffAlertsProvider } from "@/components/staff/StaffAlerts";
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

async function Reminder() {
  // No reminder is better than a broken page.
  const banner = await readBanner().catch((error) => {
    console.error("Error reading the billing reminder:", error);
    return null;
  });
  return <BillingReminder banner={banner} />;
}

// The alert centre wraps every staff page, so new orders and requests ring and are counted wherever the person is
// (components/staff/StaffAlerts.tsx); the bell and the "Sound is off" line are its only marks on the screen.
export default async function Layout({ children }: { children: React.ReactNode }) {
  // The kitchen and the bar have one page, so they get a slim top bar instead of the side menu (read once per request: the
  // sidebar's own read is the same cached call).
  const who = await getSidebarData();
  const station = who.success && (who.data?.role === "kitchen" || who.data?.role === "bar") ? who.data : null;
  // Once the subscription has ended nothing arrives any more, so there is no bell and no word about its sound.
  const alerts = (await currentPlan().catch(() => null)) !== "none";
  return (
    <SidebarProvider>
      {/* The first thing Tab reaches: straight past the sidebar's links to the page itself. */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-ring"
      >
        Skip to content
      </a>
      {!station && <TabletSidebarDefault />}
      <StaffAlertsProvider>
        <UpdateNotice />
        {/* Says why a person was sent here from a page they may not use (reads the address, so it waits in a Suspense). */}
        <Suspense fallback={null}>
          <NoAccessNotice />
        </Suspense>
        {!station && <AppSidebar />}
        {/* The kitchen's and bar's screen fills the window exactly, so each of its columns scrolls on its own and the top bar stays. */}
        <SidebarInset className={station ? "h-svh max-h-svh overflow-hidden" : undefined}>
          {station && (
            <StationBar
              businessName={station.businessName}
              logoUrl={station.logoUrl}
              role={station.role as "kitchen" | "bar"}
              username={station.username}
            >
              <AlertsBell />
            </StationBar>
          )}
          {/* Only on a phone: the way to open the hidden sidebar, and the bell. From 768px there is no top bar (it only
              repeated the page's own title); the sidebar folds from its own button (SidebarBrand). */}
          <header className={`${station ? "hidden" : "flex"} h-14 shrink-0 items-center gap-2 px-4 md:hidden`}>
            <SidebarTrigger className="-ml-2 h-11 w-11" aria-label="Open menu" />
            {alerts && (
              <div className="ml-auto shrink-0">
                <AlertsBell />
              </div>
            )}
          </header>
          {/* From 768px the bell is shown in the page's header, after its buttons (PinnedBell, PageHeader). It is made
              here, not in each page, so it keeps its count while moving between pages instead of loading again. */}
          {!station && alerts && (
            <PinnedBell>
              <AlertsBell />
            </PinnedBell>
          )}
          {/* The "Sound is off" line is the page's first row. */}
          <div id="main-content" tabIndex={-1} className={`flex min-w-0 flex-1 flex-col pt-2 outline-none md:pt-3 ${station ? "min-h-0" : ""}`}>
            {alerts && <SoundBar />}
            {isRestaurantManagerRole(who.data?.role) && (
              <Suspense fallback={null}>
                <Reminder />
              </Suspense>
            )}
            <GoogleLinkBanner />
            {children}
          </div>
        </SidebarInset>
      </StaffAlertsProvider>
    </SidebarProvider>
  );
}
