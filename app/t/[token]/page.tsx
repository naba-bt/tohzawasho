// app/t/[token]/page.tsx
import { getPublicMenuDataByToken } from "@/lib/actions/table/actions";
import MenuUnavailable from "@/components/customer-menu/MenuUnavailable";
import { isMenuNotFound, MENU_UNAVAILABLE } from "@/lib/menu/not-found";
import { notFound } from "next/navigation";
import { cache } from "react";
import CustomerMenuClient from "./client";

// Rendered once per table and served from the CDN, like the legacy menu route. Replace QR,
// archiving and table edits drop the page by path (see invalidateTableToken); the time is
// only a safety net.
export const revalidate = 900;

// No pages are built ahead of time. An empty list (with dynamicParams left on) renders each
// token on its first scan and caches it from then on.
export function generateStaticParams() {
  return [];
}

// The page and generateMetadata both need the menu: look it up once per render.
const getMenu = cache(getPublicMenuDataByToken);

interface PublicMenuPageProps {
  params: Promise<{ token: string }>;
}

export default async function PublicMenuPage({ params }: PublicMenuPageProps) {
  const { token } = await params;

  const result = await getMenu(token);

  if (!result.success || !result.data) {
    // Only a restaurant or table that does not exist is a 404 (kept with the page for up to 15 minutes). Any other
    // failure, such as a database timeout, is thrown: Next then keeps serving the last good page and tries again on the
    // next request, instead of keeping "not found" for a menu that exists (review of #170).
    if (isMenuNotFound(result.error)) notFound();
    if (result.error === MENU_UNAVAILABLE) return <MenuUnavailable />;
    throw new Error(result.error ?? "The menu could not be loaded");
  }

  return <CustomerMenuClient key={token} menuData={result.data} token={token} />;
}

export async function generateMetadata({ params }: PublicMenuPageProps) {
  const { token } = await params;

  try {
    const result = await getMenu(token);

    if (result.success && result.data) {
      const { restaurant, table } = result.data;
      return {
        title: `${restaurant.business_name} - Table ${table.table_number}`,
        description: `View the menu for ${restaurant.business_name} located in ${restaurant.location}. Currently serving Table ${table.table_number}.`,
        openGraph: {
          title: `${restaurant.business_name} Menu`,
          description: `Scan and order from Table ${table.table_number}`,
          images: restaurant.logo_url ? [restaurant.logo_url] : [],
        },
      };
    }
  } catch (error) {
    console.error("Error generating metadata:", error);
  }

  return {
    title: "Restaurant Menu",
    description: "View our delicious menu",
  };
}
