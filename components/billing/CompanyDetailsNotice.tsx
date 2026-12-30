// components/billing/CompanyDetailsNotice.tsx
// Says on screen, never on paper, what our invoices still leave out (lib/plans/company.ts). Nothing once all of it is filled in.
import { TriangleAlert } from "lucide-react";
import { missingCompanyDetails } from "@/lib/plans/company";

export function CompanyDetailsNotice() {
  const missing = missingCompanyDetails();
  if (missing.length === 0) return null;
  return (
    <div role="note" className="flex gap-3 rounded-xl bg-status-pay-soft px-4 py-3 text-sm text-status-pay-ink print:hidden">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0">
        <span className="font-semibold">Do not send invoices to restaurants yet.</span> Our own details are still missing on them: {missing.join(", ")}. Until then no renewal invoice is issued by itself.
      </p>
    </div>
  );
}
