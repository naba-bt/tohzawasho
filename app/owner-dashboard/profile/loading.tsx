import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { AccountInfoSkeleton } from "./_components/accountInfo";

// The Profile page while its details load: the real title, then the same preview and form cards as grey blocks.
export default function Loading() {
  return (
    <PageShell animate={false}>
      <PageHeader
        rise={false}
        title="Profile"
        description="Your restaurant's logo, photos, opening hours and contact details. Guests see these on your menu."
      />
      <AccountInfoSkeleton />
    </PageShell>
  );
}
