import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Ordering Software for Restaurants, Cafés and Bars",
  description:
    "A screen for the waiter, the kitchen, the bar and the owner. Orders from the tables, split bills, takeaway and QR cards in your own colours.",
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
