// app/owner-dashboard/settings/page.tsx
import { getTaxSettings } from "@/lib/actions/settings/actions";
import SettingsClient from "./settings-client";

// Loads the tax rates on the server so the form is filled when the page arrives. If
// that fails the client falls back to fetching them itself.
export default async function SettingsPage() {
  const result = await getTaxSettings().catch(() => null);
  return (
    <SettingsClient
      initialSettings={result?.success && result.data ? result.data : null}
    />
  );
}
