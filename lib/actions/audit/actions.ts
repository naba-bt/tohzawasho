// lib/actions/audit/actions.ts
"use server";

import { requirePermission } from "@/lib/auth/roles";
import { listAuditedRestaurants, listPlatformAccountHistory, type PlatformAuditRow } from "@/lib/auth/accounts";

export type PlatformAudit = { entries: PlatformAuditRow[]; page: number; hasMore: boolean; scope: string; restaurants: { id: string; name: string }[] };

/** Account changes across every restaurant and the platform itself. Only the super admin. */
export async function getPlatformAccountHistory(input: { page?: number; scope?: string } = {}): Promise<{ success: true; audit: PlatformAudit } | { success: false; error: string }> {
  const guard = await requirePermission("platform:account-audit.view");
  if (!guard.ok) return { success: false, error: guard.error };
  try {
    const [history, restaurants] = await Promise.all([listPlatformAccountHistory(input), listAuditedRestaurants()]);
    const known = input.scope === "platform" || restaurants.some((r) => r.id === input.scope);
    return { success: true, audit: { ...history, scope: known ? (input.scope as string) : "all", restaurants } };
  } catch (error) {
    console.error("Error reading the platform account history:", error);
    return { success: false, error: "Failed to load the account history" };
  }
}
