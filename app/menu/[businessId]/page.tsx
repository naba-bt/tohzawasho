// app/menu/[businessId]/page.tsx
// The restaurant's menu at no table, view only (docs/plans/next-party-and-write-offs.md, 3.8): where a phone's tab
// goes when its visit at a table ended (paid, written off, closed). The dishes and prices, with sold-out labels;
// nothing can be added or sent, and there is no table, so an old tab opened at home cannot order for one.
// Rendered once per restaurant and served from the cache like a table's page; a menu edit drops it (menu-<id> tag).
import { getPublicRestaurantMenu } from "@/lib/actions/table/actions";
import MenuUnavailable from "@/components/customer-menu/MenuUnavailable";
import { isMenuNotFound, MENU_UNAVAILABLE } from "@/lib/menu/not-found";
import { notFound } from "next/navigation";
import { cache } from "react";
import CustomerMenuClient from "@/app/t/[token]/client";

export const revalidate = 900;

export function generateStaticParams() {
  return [];
}

interface RestaurantMenuPageProps {
  params: Promise<{ businessId: string }>;
}

const getMenu = cache(getPublicRestaurantMenu);

export default async function RestaurantMenuPage({ params }: RestaurantMenuPageProps) {
  const { businessId } = await params;
  const result = await getMenu(businessId);
  if (!result.success || !result.data) {
    // Only a restaurant or table that does not exist is a 404 (kept with the page for up to 15 minutes). Any other
    // failure, such as a database timeout, is thrown: Next then keeps serving the last good page and tries again on the
    // next request, instead of keeping "not found" for a menu that exists (review of #170).
    if (isMenuNotFound(result.error)) notFound();
    if (result.error === MENU_UNAVAILABLE) return <MenuUnavailable />;
    throw new Error(result.error ?? "The menu could not be loaded");
  }

  // No table: the client is in view-only mode and never reads one (the empty table only completes the shape).
  return <CustomerMenuClient key={businessId} menuData={{ ...result.data, table: { id: "", table_number: "" } }} viewOnly />;
}

export async function generateMetadata({ params }: RestaurantMenuPageProps) {
  const { businessId } = await params;
  const result = await getMenu(businessId).catch(() => null);
  if (result?.success && result.data) {
    const { restaurant } = result.data;
    return {
      title: `${restaurant.business_name} - Menu`,
      description: `The menu of ${restaurant.business_name} in ${restaurant.location}.`,
      openGraph: {
        title: `${restaurant.business_name} Menu`,
        description: `The menu of ${restaurant.business_name}`,
        images: restaurant.logo_url ? [restaurant.logo_url] : [],
      },
    };
  }
  return { title: "Restaurant Menu", description: "View our delicious menu" };
}
