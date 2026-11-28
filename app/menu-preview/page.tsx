// app/menu-preview/page.tsx
// The guest menu for the owner's own restaurant, shown inside the phone on the owner's Menu page. It is a
// page of its own (not part of the dashboard) so it looks exactly like a scan, and whatever is tapped in
// it stays in it. Owner only; never indexed.
import CustomerMenuClient from "@/app/t/[token]/client";
import { getMenuPreviewData } from "@/lib/actions/table/actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Menu preview", robots: { index: false, follow: false } };

export default async function MenuPreviewPage() {
  const result = await getMenuPreviewData();

  if (!result.success || !result.data) {
    const message = result.noTable
      ? "Add a table first. The preview is the page a guest sees when they scan a table's QR code."
      : "The preview is not available right now.";
    return (
      <main className="flex min-h-screen items-center justify-center p-8 text-center text-sm text-stone-600">
        {message}
      </main>
    );
  }

  return <CustomerMenuClient menuData={result.data} />;
}
