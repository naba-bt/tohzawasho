// app/menu/[businessId]/[tableId]/page.tsx
// Legacy URL, kept so QRs printed before the token change still work.
import { getTableTokenByIds } from "@/lib/actions/table/actions";
import { notFound, redirect } from "next/navigation";

export const dynamic = "force-dynamic";

interface LegacyMenuPageProps {
  params: Promise<{
    businessId: string;
    tableId: string;
  }>;
}

export default async function LegacyMenuPage({ params }: LegacyMenuPageProps) {
  const { businessId, tableId } = await params;

  const token = await getTableTokenByIds(businessId, tableId);
  if (!token) notFound();

  redirect(`/t/${token}`);
}
