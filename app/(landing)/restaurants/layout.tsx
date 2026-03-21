import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "For Restaurant Owners",
  description:
    "Discover how restaurant owners can use QR menus to update items instantly, reduce printing costs, and improve customer experience.",
  alternates: {
    canonical: "/restaurants",
  },
};

export default function RestaurantsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
