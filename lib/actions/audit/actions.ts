// lib/actions/audit/actions.ts
"use server";

import { requirePermission } from "@/lib/auth/roles";
import { listAuditedRestaurants, listPlatformAccountHistory, type PlatformAuditRow } from "@/lib/auth/accounts";
import { isAuditUiEnabled } from "@/lib/audit/flag";
import { parseActivityQuery, visibleGroups, type ActivityQuery } from "@/lib/audit/activity-query";
import { authorizedCategories } from "@/lib/audit/policy";
import { listAuditEvents, type ActivityRow } from "@/lib/audit/query";
import { listAccountOptions, listRestaurantOptions, type Option } from "@/lib/audit/people";
import { auditViewerFor } from "@/lib/audit/viewer";
import type { AuditGroup } from "@/lib/audit/events";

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

type Params = Record<string, string | string[] | undefined>;

export type ActivityPage = {
  query: ActivityQuery;
  rows: ActivityRow[];
  nextCursor: string | null;
  /** Set when no start date was given and only the most recent days are shown (platform page). */
  windowDays: number | null;
  /** What this viewer may open, so the page shows only what the server would allow. */
  can: { security: boolean; export: boolean };
  groups: AuditGroup[];
  /** Platform page: the restaurants for the Where filter. Restaurant page: its own accounts for Done by. */
  options: Option[];
};

async function readActivity(
  guard: { role: string; businessId: string },
  params: Params,
  options: () => Promise<Option[]>,
): Promise<{ success: true; activity: ActivityPage } | { success: false; error: string }> {
  try {
    const viewer = await auditViewerFor(guard);
    const query = parseActivityQuery(params, viewer);
    const result = await listAuditEvents(viewer, {
      category: query.tab === "security" ? "security" : "audit",
      where: query.where,
      by: query.by,
      group: query.group,
      outcome: query.outcome,
      from: query.from,
      to: query.to,
      cursor: query.cursor,
    });
    if (!result.ok) return { success: false, error: result.error === "bad_cursor" ? "That page is no longer available" : "You do not have permission to do this" };
    const categories = authorizedCategories(viewer);
    return {
      success: true,
      activity: {
        query,
        rows: result.rows,
        nextCursor: result.nextCursor,
        windowDays: result.windowDays,
        can: { security: categories.includes("security"), export: guard.role === "super-admin" },
        groups: visibleGroups(viewer),
        options: await options(),
      },
    };
  } catch (error) {
    // The cause goes to the log, never to the page.
    console.error("Error reading the activity log:", error);
    return { success: false, error: "Could not load activity" };
  }
}

/** The platform Activity page: the super admin, or a platform admin who was granted platform:audit.view. */
export async function getPlatformActivity(params: Params = {}): Promise<{ success: true; activity: ActivityPage } | { success: false; error: string }> {
  const guard = await requirePermission("platform:audit.view");
  if (!guard.ok) return { success: false, error: guard.error };
  if (!isAuditUiEnabled()) return { success: false, error: "Not found" };
  return readActivity(guard, params, listRestaurantOptions);
}

/** The restaurant Activity page: the owner, or a restaurant admin who was granted audit:view. The restaurant is the session's. */
export async function getRestaurantActivity(params: Params = {}): Promise<{ success: true; activity: ActivityPage } | { success: false; error: string }> {
  const guard = await requirePermission("audit:view");
  if (!guard.ok) return { success: false, error: guard.error };
  if (!isAuditUiEnabled()) return { success: false, error: "Not found" };
  return readActivity(guard, params, () => listAccountOptions(guard.businessId));
}
