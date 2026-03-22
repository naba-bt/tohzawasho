import type { Metadata } from "next";
import HomeClient from "./home-client";

export const metadata: Metadata = {
  title: "Digital Menu Platform",
  description:
    "Modern QR menu platform for restaurants to publish menus instantly, reduce reprinting costs, and improve guest experience.",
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
    description:
      "Digital QR menu platform for restaurants to manage menus, update items instantly, and improve the customer dining experience.",
    url: process.env.NEXT_PUBLIC_APP_URL || "https://tohzawasho.com",
    contactPoint: {
      "@type": "ContactPoint",
      telephone: "+975 17991226",
      contactType: "customer service",
      email: "info@naba-tech.com",
    },
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
  };

  return (
    <>
      {/* JSON-LD Schema Integration */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <HomeClient />
    </>
  );
}
