// app/t/[token]/page.tsx
import { getPublicMenuDataByToken } from "@/lib/actions/table/actions";
import { notFound } from "next/navigation";
import CustomerMenuClient from "./client";

// Always fetch fresh data — never serve a cached version
export const dynamic = "force-dynamic";

interface PublicMenuPageProps {
  params: Promise<{ token: string }>;
}

export default async function PublicMenuPage({ params }: PublicMenuPageProps) {
  const { token } = await params;

  const result = await getPublicMenuDataByToken(token);

  if (!result.success || !result.data) {
    notFound();
  }

  return <CustomerMenuClient menuData={result.data} />;
}

export async function generateMetadata({ params }: PublicMenuPageProps) {
  const { token } = await params;

  try {
    const result = await getPublicMenuDataByToken(token);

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
