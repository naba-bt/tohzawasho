"use client";

import { Button } from "@/components/ui/shadcn-button";
import { ArrowLeft, Printer } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

interface ReceiptPrintControlsProps {
  autoPrint: boolean;
  returnTo: string;
}

export default function ReceiptPrintControls({
  autoPrint,
  returnTo,
}: ReceiptPrintControlsProps) {
  const router = useRouter();
  const hasPrintedRef = useRef(false);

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

  return (
    <div className="print:hidden flex items-center justify-center gap-2 mb-4">
      <Button type="button" onClick={() => window.print()}>
        <Printer className="h-4 w-4 mr-1.5" />
        Print Bill
      </Button>
      <Button type="button" variant="outline" onClick={() => router.push(returnTo)}>
        <ArrowLeft className="h-4 w-4 mr-1.5" />
        No Bill Needed
      </Button>
    </div>
  );
}
