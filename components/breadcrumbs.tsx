"use client";

import { usePathname } from "next/navigation";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
} from "@/components/ui/breadcrumb";
import { ownerPageTitle } from "@/lib/owner/pages";

// The header shows the page you are on, under the same name the sidebar and the page title use. The old
// first crumb ("Owner Dashboard") linked to a page that does not exist, so it is gone.
export function Breadcrumbs() {
  const pathname = usePathname();
  const segments = pathname.split("/").filter(Boolean);
  const title =
    ownerPageTitle(segments[1]) ??
    // The page's own name, also below it: /super-admin-dashboard/billing/<id> is still Billing.
    (segments[1] ?? segments[0] ?? "")
      .split("-")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");

  return (
    <Breadcrumb>
      <BreadcrumbList>
        <BreadcrumbItem>
          <BreadcrumbPage>{title}</BreadcrumbPage>
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  );
}
