import { redirect } from "next/navigation";

interface LegacyReceiptPageProps {
  params: Promise<{
    paymentId: string;
  }>;
  searchParams: Promise<{
    autoprint?: string;
    returnTo?: string;
  }>;
}

export default async function LegacyReceiptPage({
  params,
  searchParams,
}: LegacyReceiptPageProps) {
  const { paymentId } = await params;
  const { autoprint, returnTo } = await searchParams;
  const qs = new URLSearchParams();

  if (autoprint) qs.set("autoprint", autoprint);
  if (returnTo) qs.set("returnTo", returnTo);

  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  redirect(`/receipt/${paymentId}${suffix}`);
}
