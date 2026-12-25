import type { Metadata } from "next";

import { OrderStory } from "@/components/landing/order-story";
import { Pricing } from "@/components/landing/pricing";
import {
  CallAWaiter,
  DayInNumbers,
  HowToStart,
  KitchenAndBar,
  LastCall,
  MenuAndTables,
  Questions,
} from "@/components/landing/sections";
import { SiteFooter } from "@/components/landing/site-footer";
import { PLAN_PRICES, PLANS } from "@/lib/plans/prices";

const DESCRIPTION =
  "Guests scan the QR card on their table, read your menu and order from their own phone. Your staff, kitchen and bar see every order, and the bill adds itself up.";

export const metadata: Metadata = {
  title: "QR Menus and Table Ordering for Restaurants in Bhutan",
  description: DESCRIPTION,
  alternates: {
    canonical: "/",
  },
};

export default function LandingPage() {
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": ["SoftwareApplication", "Organization"],
    name: "Toh Zawa Sho",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    description: DESCRIPTION,
    url: process.env.NEXT_PUBLIC_APP_URL || "https://tohzawasho.com",
    contactPoint: {
      "@type": "ContactPoint",
      telephone: "+975 17991226",
      contactType: "customer service",
      email: "info@naba-tech.com",
    },
    offers: PLANS.map((plan) => ({
      "@type": "Offer",
      name: plan === "basic" ? "Basic, monthly" : "Premium, monthly",
      price: String(PLAN_PRICES[plan].monthly),
      priceCurrency: "BTN",
    })),
  };

  return (
    <>
      {/* JSON-LD Schema Integration */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <main>
        <OrderStory />
        <CallAWaiter />
        <KitchenAndBar />
        <MenuAndTables />
        <DayInNumbers />
        <Pricing />
        <HowToStart />
        <Questions />
        <LastCall />
      </main>
      <SiteFooter />
    </>
  );
}
