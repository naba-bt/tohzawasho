// app/owner-dashboard/menu-setup/page.tsx
import { getMenuSetupBootstrap } from "@/lib/actions/menu/actions";
import { requirePagePermission } from "@/lib/auth/page-guard";
import MenuSetupClient from "./menu-setup-client";

// Loads the setup status and the menu on the server so the page arrives filled in. If
// that fails the client falls back to fetching them itself.
export default async function MenuSetupPage() {
  await requirePagePermission("menu:edit");
  const result = await getMenuSetupBootstrap().catch(() => null);
  return <MenuSetupClient initialBootstrap={result?.success ? result : null} />;
}
