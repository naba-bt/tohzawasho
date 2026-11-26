import type { Metadata } from "next";
import "./globals.css";
import { Poppins } from "next/font/google";
import { Toaster } from "react-hot-toast";
import { AuthProvider } from "@/components/AuthProvider";

const appUrl =
  process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ||
  "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(appUrl),
  title: {
    default: "Toh Zawa Sho",
    template: "%s | Toh Zawa Sho",
  },
  description:
    "Digital QR menu platform for restaurants to manage menus, update items instantly, and improve the customer dining experience.",
  alternates: {
    canonical: "/",
  },
  // The tab icon follows the browser's theme: the logo with white letters on a dark tab, black letters on a
  // light one, both with no background. (/favicon.ico, the black-letter one, answers browsers that ask for it
  // without reading these links.)
  icons: {
    icon: [
      { url: "/favicon-light.png", type: "image/png", sizes: "256x256", media: "(prefers-color-scheme: light)" },
      { url: "/favicon-dark.png", type: "image/png", sizes: "256x256", media: "(prefers-color-scheme: dark)" },
    ],
  },
  openGraph: {
    type: "website",
    title: "Toh Zawa Sho | Digital QR Menu for Restaurants",
    description:
      "Create and manage digital restaurant menus with QR codes, instant updates, and beautiful mobile-first customer experiences.",
    url: "/",
    siteName: "Toh Zawa Sho",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: "Toh Zawa Sho | Digital QR Menu for Restaurants",
    description:
      "Manage restaurant menus digitally with QR code access, instant updates, and modern customer browsing.",
  },
};

const poppins = Poppins({
  weight: ["400", "500", "600", "700"],
  subsets: ["latin"],
  variable: "--font-poppins",
});

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className={`${poppins.variable} bg-screen font-sans antialiased`}>
        <AuthProvider>
          {children} <Toaster position="top-right" containerClassName="print:hidden" />
        </AuthProvider>
      </body>
    </html>
  );
}
