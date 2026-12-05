import LandingHeader from "@/components/header/landing-header";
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
    <div className={`font-poppins w-screen h-screen  bg-screen`}>
      <LandingHeader />
      {children}
    </div>
  );
}
