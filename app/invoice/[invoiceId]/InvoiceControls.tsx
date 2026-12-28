"use client";

import Link from "next/link";
import { ArrowLeft, Printer } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";

/** Back to the restaurant's billing page, and print. On screen only. */
export default function InvoiceControls({ businessId }: { businessId: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <Button asChild variant="outline">
        <Link href={`/super-admin-dashboard/billing/${businessId}`}>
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
