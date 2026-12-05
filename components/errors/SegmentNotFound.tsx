// The "not found" page inside a dashboard: it renders inside that dashboard's layout, so the sidebar stays and the
// person is told in the page's own place. Used by a notFound() thrown from a dashboard page (the Activity page when
// the audit screen is off). An address that matches no page at all gets the root page instead (app/not-found.tsx).
import Link from "next/link";
import { PRIMARY_BUTTON } from "@/components/errors/styles";

export default function SegmentNotFound({ homeHref, homeLabel }: { homeHref: string; homeLabel: string }) {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-3 px-6 py-16 text-center">
      <p className="text-sm font-bold tracking-widest text-copper-800">404</p>
      <h1 className="text-xl font-semibold">This page isn&apos;t available</h1>
      <p className="text-sm text-muted-foreground">It may have been turned off or moved. Use the menu to find what you need.</p>
      <Link href={homeHref} className={`${PRIMARY_BUTTON} mt-2`}>
        {homeLabel}
      </Link>
    </div>
  );
}
