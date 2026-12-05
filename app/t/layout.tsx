// app/t/layout.tsx
// The customer menu's typeface. Plus Jakarta Sans is narrow and calm at small sizes, has clear figures for prices and
// a heavy weight for category headings; the rest of the app is set in Inter (text) and Plus Jakarta Sans (headings), see
// app/layout.tsx.
import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";

// A table's menu is reached by scanning its QR code, never by search. Nothing here asks to be indexed, and the root layout's
// canonical address ("/") would tell search engines that every menu is a copy of the home page, so it is cleared.
export const metadata: Metadata = { robots: { index: false, follow: false }, alternates: { canonical: null } };

// The browser's own bars match the menu's off-white page instead of picking up a colour.
export const viewport: Viewport = { themeColor: "#FBFEF9" };

const menuFont = Plus_Jakarta_Sans({
  weight: ["400", "500", "600", "700", "800"],
  subsets: ["latin"],
  display: "swap",
});

export default function CustomerMenuLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {/* On :root, not a wrapper, so dialogs (rendered in portals at the end of body) get it too. */}
      <style>{`:root{--font-menu:${menuFont.style.fontFamily}}`}</style>
      {children}
    </>
  );
}
