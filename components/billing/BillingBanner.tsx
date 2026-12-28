"use client";
// components/billing/BillingBanner.tsx
// The reminder on top of every owner page (docs/plans/subscription-plans.md, 8.3). Hiding it lasts for the day, on this device; it comes
// back the next day, and at once when it has something else to say. Billing says the same in its own page, and Tables has the open bills.
import { useEffect, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { X } from "lucide-react";
import { NoticeBox } from "@/components/billing/NoticeBox";
import { hiddenKey, watchBanner } from "@/lib/client/banner-watch";
import type { Banner } from "@/lib/plans/banner";

const HIDDEN = "tzs_billing_banner_hidden";
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function read(): string | null {
  try {
    return localStorage.getItem(HIDDEN);
  } catch {
    return null; // storage is switched off: it cannot be hidden, which is better than never shown
  }
}

function hide(what: string): void {
  try {
    localStorage.setItem(HIDDEN, what);
  } catch {}
  for (const listener of [...listeners]) listener();
}

/** The layout keeps its first answer while pages change, so this asks for the page again when another reminder is due. */
export function BillingReminder({ banner }: { banner: Banner | null }) {
  const router = useRouter();
  const shown = useRef(banner);
  useEffect(() => {
    shown.current = banner;
  }, [banner]);
  useEffect(() => watchBanner(() => shown.current, () => router.refresh()), [router]);
  return banner && <BillingBanner banner={banner} />;
}

function BillingBanner({ banner }: { banner: Banner }) {
  const pathname = usePathname();
  const what = hiddenKey(banner);
  const hidden = useSyncExternalStore(subscribe, () => read() === what, () => true);
  const shownThere = pathname === "/owner-dashboard/billing" || (banner.kind === "settle" && pathname === "/owner-dashboard/tables");
  if (hidden || shownThere) return null;
  return (
    <NoticeBox
      notice={banner.opens ? banner : { ...banner, ask: "Tell the owner." }}
      className="mx-4 mb-2 sm:mx-6"
      link={
        banner.opens && (
          <Link
            href="/owner-dashboard/billing"
            className="whitespace-nowrap rounded-sm font-semibold underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Go to Billing
          </Link>
        )
      }
    >
      <button
        type="button"
        aria-label="Hide for today"
        onClick={() => hide(what)}
        className="-my-2 -mr-2 grid size-9 shrink-0 place-items-center rounded-md opacity-75 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring coarse:-my-3 coarse:-mr-3 coarse:size-11"
      >
        <X aria-hidden className="size-4" />
      </button>
    </NoticeBox>
  );
}
