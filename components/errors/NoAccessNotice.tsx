"use client";

// Says, once, why a person landed here: they opened a page they may not use and were sent back. The redirect adds
// ?notice=... to the address (withNotice in lib/auth/routing.ts); this shows one toast for it and takes the
// mark off the address, so a reload or a shared link does not say it again. It renders nothing itself.

import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import { NO_ACCESS_NOTICE, NOT_IN_PLAN_NOTICE, PLAN_ENDED_NOTICE, type Notice } from "@/lib/auth/routing";

const WORDS: Record<Notice, string> = {
  [NO_ACCESS_NOTICE]: "You don't have access to that page.",
  [NOT_IN_PLAN_NOTICE]: "Your plan doesn't include that page.",
  [PLAN_ENDED_NOTICE]: "Your subscription has ended.",
};

export default function NoAccessNotice() {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const notice = params.get("notice");
  const words = notice !== null && Object.hasOwn(WORDS, notice) ? WORDS[notice as Notice] : null;

  useEffect(() => {
    if (!words) return;
    // A fixed id: the effect can run twice (development, a re-render) and the person should still see one toast.
    toast.error(words, { id: "no-access" });
    const rest = new URLSearchParams(params.toString());
    rest.delete("notice");
    const query = rest.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [words, params, pathname, router]);

  return null;
}
