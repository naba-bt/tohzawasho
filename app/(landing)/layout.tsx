import LandingHeader from "@/components/header/landing-header";
import { SiteFooter } from "@/components/landing/site-footer";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Digital QR Menu for Restaurants",
  description:
    "Replace printed menus with a digital QR menu system. Update menu items instantly and improve the dining experience.",
  alternates: {
    canonical: "/",
  },
};

export default function LandingLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <div data-site className="min-h-dvh w-full bg-[#f8f5f2] font-sans selection:bg-copper-200 selection:text-copper-950">
      <LandingHeader />
      {children}
      <SiteFooter />
    </div>
  );
}
