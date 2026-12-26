"use client";

import Link from "next/link";
import { ArrowLeft, Printer } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";

/** Back to the billing page the invoice belongs to, and print. On screen only. */
export default function InvoiceControls({ backTo }: { backTo: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <Button asChild variant="outline">
        <Link href={backTo}>
          <ArrowLeft aria-hidden />
          Back
        </Link>
      </Button>
      <Button type="button" onClick={() => window.print()}>
        <Printer aria-hidden />
        Print or save as PDF
      </Button>
    </div>
  );
}
