// app/owner-dashboard/settings/page.tsx
import { getPaymentQr, getTaxSettings } from "@/lib/actions/settings/actions";
import { requirePlanForPage } from "@/lib/auth/page-guard";
import { requirePermission } from "@/lib/auth/roles";
import { currentPlan } from "@/lib/auth/current-plan";
import { isDelegationEnabled } from "@/lib/auth/permissions";
import SettingsClient from "./settings-client";

// Loads the tax rates on the server so the form is filled when the page arrives. If
// that fails the client falls back to fetching them itself.
// The tax rates and the payment QR belong to the owner (finance-settings:manage). For a restaurant admin the
// section is left out and not even loaded.
export default async function SettingsPage() {
  await requirePlanForPage("waiter-call:configure"); // the one setting that is in every plan
  const canEditBilling = (await requirePermission("finance-settings:manage").catch(() => null))?.ok === true;
  // Choosing what waiters and others may do beyond their usual work is the owner's alone (permissions:delegate).
  const canDelegate = isDelegationEnabled() && (await requirePermission("permissions:delegate").catch(() => null))?.ok === true;
  const [result, qr] = canEditBilling
    ? await Promise.all([getTaxSettings().catch(() => null), getPaymentQr().catch(() => null)])
    : [null, null];
  return (
    <SettingsClient
      initialSettings={result?.success && result.data ? result.data : null}
      initialPaymentQr={qr?.success && qr.data ? qr.data : null}
      canEditBilling={canEditBilling}
      canDelegate={canDelegate}
      premium={(await currentPlan()) === "premium"}
    />
  );
}
