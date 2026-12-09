import type { Metadata } from "next";
import "./globals.css";
import { Inter, Plus_Jakarta_Sans } from "next/font/google";
import { Toaster } from "react-hot-toast";
import { AuthProvider } from "@/components/AuthProvider";
import { QuietScrollbars } from "@/components/ui/quiet-scrollbars";
import { PageUnlockGuard } from "@/components/ui/page-unlock-guard";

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

// The app's two typefaces. Inter sets the text (made for small screen type, compact, and its digits line up in columns
// when `tabular-nums` is on: prices, table numbers, waits). Plus Jakarta Sans sets the headings (h1 and h2, see
// globals.css); the customer menu uses the same face for everything (app/t/layout.tsx). Both are variable fonts.
const uiText = Inter({
  subsets: ["latin"],
  variable: "--font-ui",
});

const heading = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-heading",
});

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className={`${uiText.variable} ${heading.variable} bg-screen font-sans antialiased`}>
        <AuthProvider>
          {children} <Toaster position="top-right" containerClassName="print:hidden" />
          <QuietScrollbars />
          <PageUnlockGuard />
        </AuthProvider>
      </body>
    </html>
  );
}
