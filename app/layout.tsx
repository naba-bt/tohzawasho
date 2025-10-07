import type { Metadata } from "next";
import "./globals.css";
import { Poppins } from "next/font/google";
import { Toaster } from "react-hot-toast";
import { AuthProvider } from "@/components/AuthProvider";

export const metadata: Metadata = {
  title: "Toh Zawa Sho",
  description: "Elite ordering system for your restaurant",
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
