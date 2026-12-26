"use client";

import { Button } from "@/components/ui/shadcn-button";
import { ArrowLeft, CheckCircle2, Printer } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

interface ReceiptPrintControlsProps {
  autoPrint: boolean;
  returnTo: string;
}

// After the print dialog closes the page goes back by itself, so the waiter is not left on a finished bill.
const RETURN_AFTER_SECONDS = 3;

function returnLabel(returnTo: string): string {
  if (returnTo.startsWith("/owner-dashboard/transactions")) return "Transactions";
  if (returnTo.startsWith("/owner-dashboard/order")) return "Orders";
  if (returnTo.startsWith("/owner-dashboard/tables")) return "Tables";
  if (returnTo.startsWith("/owner-dashboard/billing")) return "Billing";
  return "Dashboard";
}

export default function ReceiptPrintControls({
  autoPrint,
  returnTo,
}: ReceiptPrintControlsProps) {
  const router = useRouter();
  const hasPrintedRef = useRef(false);
  const [phase, setPhase] = useState<"ready" | "printed">("ready");
  const [seconds, setSeconds] = useState(RETURN_AFTER_SECONDS);
  const label = returnLabel(returnTo);

  const goBack = useCallback(() => router.push(returnTo), [router, returnTo]);

  // The browser fires `afterprint` when the print dialog closes, whether the bill was sent or cancelled, and also
  // for Ctrl+P. Either way the bill is done with: offer the way back (with a Stay option in case it was cancelled).
  useEffect(() => {
    const onAfterPrint = () => setPhase("printed");
    window.addEventListener("afterprint", onAfterPrint);
    return () => window.removeEventListener("afterprint", onAfterPrint);
  }, []);

  useEffect(() => {
    if (phase !== "printed") return;
    if (seconds <= 0) {
      goBack();
      return;
    }
    const timer = window.setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [phase, seconds, goBack]);

  useEffect(() => {
    if (!autoPrint || hasPrintedRef.current) return;
    hasPrintedRef.current = true;
    let cancelled = false;
    let timer: number | undefined;
    // Wait for web fonts so the first print isn't laid out with fallback fonts.
    document.fonts.ready.then(() => {
      if (cancelled) return;
      timer = window.setTimeout(() => {
        window.print();
        // Drop ?autoprint so a refresh or back navigation doesn't print again.
        const url = new URL(window.location.href);
        if (url.searchParams.has("autoprint")) {
          url.searchParams.delete("autoprint");
          router.replace(`${url.pathname}${url.search}`, { scroll: false });
        }
      }, 150);
    });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [autoPrint, router]);

  const stay = () => {
    setPhase("ready");
    setSeconds(RETURN_AFTER_SECONDS);
  };

  return (
    <div className="print:hidden mx-auto mb-4 w-full max-w-[460px] rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
          <CheckCircle2 className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-zinc-900">Bill ready</h2>
          <p className="text-sm text-zinc-600">
            Print a copy for the customer, or go back if they do not need one.
          </p>
        </div>
      </div>

      {phase === "ready" ? (
        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Button type="button" size="touch" className="h-12 text-base" onClick={() => window.print()}>
            <Printer className="mr-2 size-5" aria-hidden />
            Print Bill
          </Button>
          <Button type="button" variant="outline" size="touch" className="h-12 text-base" onClick={goBack}>
            <ArrowLeft className="mr-2 size-5" aria-hidden />
            Back to {label}
          </Button>
        </div>
      ) : (
        <div className="mt-4" role="status" aria-live="polite">
          <p className="text-sm font-medium text-zinc-900">
            Done. Going back to {label} in {seconds}s.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button type="button" size="touch" className="h-12 text-base" onClick={goBack}>
              <ArrowLeft className="mr-2 size-5" aria-hidden />
              Back to {label} now
            </Button>
            <Button type="button" variant="outline" size="touch" className="h-12 text-base" onClick={stay}>
              Stay here / print again
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
