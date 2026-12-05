// lib/auth/page-guard.ts
// The permission check for a PAGE, for the pages a granted permission can open (plan phase 1b). The proxy lets a waiter reach
// these routes without reading any grants (no database call per request); the page asks here, and sends the person back to
// where they belong when they may not be there. Owners and restaurant admins pass by default, so nothing changes for them.
import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth/roles";
import type { Permission } from "@/lib/auth/permissions";
import { withNoAccessNotice } from "@/lib/auth/routing";

export async function requirePagePermission(permission: Permission): Promise<void> {
  const access = await requirePermission(permission).catch(() => null);
  if (access?.ok) return;
  // Signed out: to the sign-in. Signed in but not allowed: back to the order page, with a word about why.
  redirect(access === null || access.error === "User not authenticated" ? "/login" : withNoAccessNotice("/owner-dashboard/order"));
}
