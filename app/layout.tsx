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
    default: "Toh Zawa Sho | Digital QR Menu for Restaurants",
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

const poppins = Poppins({
  weight: ["500"],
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
      <head>
        {/* PDF.js for PDF to image conversion */}
        <script
          src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"
          async
        ></script>
      </head>
      <body className={`${poppins.variable} bg-screen`}>
        <AuthProvider>
          {children} <Toaster position="top-right" />
        </AuthProvider>
      </body>
    </html>
  );
}
