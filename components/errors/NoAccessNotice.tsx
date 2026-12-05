"use client";

// Says, once, why a person landed here: they opened a page they may not use and were sent back. The redirect adds
// ?notice=no_access to the address (withNoAccessNotice in lib/auth/routing.ts); this shows one toast for it and takes the
// mark off the address, so a reload or a shared link does not say it again. It renders nothing itself.

import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import { NO_ACCESS_NOTICE } from "@/lib/auth/routing";

export default function NoAccessNotice() {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const flagged = params.get("notice") === NO_ACCESS_NOTICE;

  useEffect(() => {
    if (!flagged) return;
    // A fixed id: the effect can run twice (development, a re-render) and the person should still see one toast.
    toast.error("You don't have access to that page.", { id: "no-access" });
    const rest = new URLSearchParams(params.toString());
    rest.delete("notice");
    const query = rest.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [flagged, params, pathname, router]);

  return null;
}
