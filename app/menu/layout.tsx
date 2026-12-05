// app/menu/layout.tsx
import React from "react";
import type { Metadata } from "next";

// The restaurant's menu is where a guest's phone goes after a visit, not a page to find through search. As for a table's menu
// (app/t/layout.tsx): not indexed, and not claiming the home page as its canonical address.
export const metadata: Metadata = { robots: { index: false, follow: false }, alternates: { canonical: null } };

export default function CustomerMenuLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-gray-50">
      {/* Clean layout without any navigation bars for QR-scanned mobile experience */}
      {children}
    </div>
  );
}
