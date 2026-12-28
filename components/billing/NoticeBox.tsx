// components/billing/NoticeBox.tsx
// A word about the subscription: amber, or red once something has run out. The same box on Billing and on top of the other pages.
import type { ReactNode } from "react";
import { CircleAlert, CalendarClock } from "lucide-react";
import type { BillingNotice } from "@/lib/plans/notice";
import { cn } from "@/lib/utils";

/** `link` ends the sentence; `children` stand beside it. */
export function NoticeBox({ notice, className, link, children }: { notice: BillingNotice; className?: string; link?: ReactNode; children?: ReactNode }) {
  const Icon = notice.late ? CircleAlert : CalendarClock;
  return (
    <div
      role="status"
      className={cn(
        "flex gap-3 rounded-xl px-4 py-3 text-sm print:hidden",
        notice.late ? "bg-status-late-soft text-status-late-ink" : "bg-status-pay-soft text-status-pay-ink",
        className,
      )}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 flex-1 text-pretty">
        <span className="font-semibold">{notice.text}</span>
        {notice.ask && ` ${notice.ask}`} {link}
      </p>
      {children}
    </div>
  );
}
