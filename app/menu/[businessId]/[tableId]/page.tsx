// app/menu/[businessId]/[tableId]/page.tsx
// Legacy URL, kept so QRs printed before the token change still work. It renders the menu
// itself (no redirect, so a scan is one CDN hit) until the table's QR is replaced, which
// switches this URL off (legacy_redirect = false).
import {
  getPublicMenuData,
  getTableTokenByIds,
} from "@/lib/actions/table/actions";
import { notFound } from "next/navigation";
import { cache } from "react";
import CustomerMenuClient from "@/app/t/[token]/client";

export const revalidate = 900;

export function generateStaticParams() {
  return [];
}

interface LegacyMenuPageProps {
  params: Promise<{
    businessId: string;
    tableId: string;
  }>;
}

const getMenu = cache(async (businessId: string, tableId: string) => {
  const token = await getTableTokenByIds(businessId, tableId);
  if (!token) return null;
  const result = await getPublicMenuData(businessId, tableId);
  return result.success && result.data ? { menuData: result.data, token } : null;
});

export default async function LegacyMenuPage({ params }: LegacyMenuPageProps) {
  const { businessId, tableId } = await params;

  const menu = await getMenu(businessId, tableId);
  if (!menu) notFound();

  // The token only lets the open menu ask which dishes are sold out; it grants nothing else.
  return <CustomerMenuClient key={menu.token} menuData={menu.menuData} token={menu.token} />;
}

export async function generateMetadata({ params }: LegacyMenuPageProps) {
  const { businessId, tableId } = await params;

  const menu = await getMenu(businessId, tableId).catch(() => null);
  if (menu) {
    const { restaurant, table } = menu.menuData;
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

  return {
    title: "Restaurant Menu",
    description: "View our delicious menu",
  };
}
