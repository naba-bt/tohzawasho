import { PageShell } from "@/components/owner-nav/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

// Shown while an owner-dashboard page with no loading screen of its own gathers its data on the server (the sidebar is
// already on screen), so navigating responds at once. The busy pages have their own, shaped like the page. This one keeps
// the frame every owner page shares (its edges, and the title with the line under it) so the page does not shift when
// it arrives.
export default function Loading() {
  return (
    <PageShell animate={false}>
      <div aria-busy="true" className="space-y-2">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-72 max-w-full" />
        <span className="sr-only" role="status">
          Loading
        </span>
      </div>
      <Skeleton className="h-64 w-full max-w-3xl rounded-lg" />
    </PageShell>
  );
}
