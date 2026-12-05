// lib/owner/pages.ts
import type { Permission } from "@/lib/auth/permissions";

// The owner dashboard's pages: one name each, used by the sidebar, the header breadcrumb and the page
// title, so they never disagree. The urls keep the folder names (employee, order, menu-setup).

export type OwnerPageKey =
  | "dashboard"
  | "order"
  | "tables"
  | "menu-setup"
  | "employee"
  | "transactions"
  | "settings"
  | "activity"
  | "profile"
  | "guide"
  | "setup";

export const OWNER_PAGES: Record<OwnerPageKey, { title: string; icon: string }> = {
  order: { title: "Orders", icon: "ClipboardList" },
  tables: { title: "Tables", icon: "LayoutGrid" },
  dashboard: { title: "Dashboard", icon: "BarChart3" },
  "menu-setup": { title: "Menu", icon: "Utensils" },
  employee: { title: "Staff", icon: "Users" },
  transactions: { title: "Transactions", icon: "Receipt" },
  settings: { title: "Settings", icon: "Settings" },
  activity: { title: "Activity", icon: "History" },
  profile: { title: "Profile", icon: "Store" },
  guide: { title: "Guide", icon: "BookOpen" },
  setup: { title: "Setup", icon: "ListChecks" },
};

export interface NavGroup {
  label: string;
  items: OwnerPageKey[];
}

// Owners see everything, grouped by when they use it; waiter, kitchen and bar staff see Orders only.
export const OWNER_NAV_GROUPS: NavGroup[] = [
  { label: "Business", items: ["dashboard", "order", "tables", "menu-setup", "employee", "transactions"] },
  { label: "Restaurant", items: ["settings", "activity", "profile"] },
  { label: "Help", items: ["guide"] },
];

// A restaurant admin sees the pages whose server actions accept the admin role (they ask for a permission instead of
// "owner"). All of them do now; a page added later joins this list once its actions are converted, so it never
// shows a restaurant admin only refusals.
export const ADMIN_NAV_GROUPS: NavGroup[] = [
  { label: "Business", items: ["order", "tables", "menu-setup", "employee", "transactions"] },
  { label: "Restaurant", items: ["settings"] },
  { label: "Help", items: ["guide"] },
];

// A restaurant admin's sidebar is a list that depends on what the owner granted: the Dashboard (analytics:view) and Activity
// (audit:view) are delegable, so each joins only for an admin who holds it, and Activity only while its pages are switched on
// (lib/audit/flag.ts). `permissions` is what getEffectivePermissions returned.
export function adminNavGroups(permissions: readonly string[] | undefined, activityEnabled = false): NavGroup[] {
  const dashboard = !!permissions?.includes("analytics:view");
  const activity = activityEnabled && !!permissions?.includes("audit:view");
  if (!dashboard && !activity) return ADMIN_NAV_GROUPS;
  return ADMIN_NAV_GROUPS.map((g) => {
    if (g.label === "Business" && dashboard) return { ...g, items: ["dashboard" as const, ...g.items] };
    if (g.label === "Restaurant" && activity) return { ...g, items: [...g.items, "activity" as const] };
    return g;
  });
}

// The owner's sidebar, without Activity while the pages are switched off (the route is not found then, so the link must not show).
export function ownerNavGroups(activityEnabled = false): NavGroup[] {
  return activityEnabled
    ? OWNER_NAV_GROUPS
    : OWNER_NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((key) => key !== "activity") }));
}

export const STAFF_NAV_GROUPS: NavGroup[] = [{ label: "Service", items: ["order"] }];

/**
 * The pages a granted permission can open for a waiter (plan phase 1b), and the permission each one needs. The proxy lets a
 * waiter reach these paths while delegation is on, the sidebar shows the ones the waiter holds, and each page asks for its
 * permission itself (lib/auth/page-guard.ts).
 */
export const GRANTABLE_PAGES = {
  dashboard: "analytics:view",
  tables: "table:manage",
  "menu-setup": "menu:edit",
  transactions: "payment:history",
} as const satisfies Partial<Record<OwnerPageKey, Permission>>;

export const GRANTABLE_PAGE_PATHS: string[] = Object.keys(GRANTABLE_PAGES).map((page) => `/owner-dashboard/${page}`);

/** What a waiter's sidebar shows: Orders, and the pages whose permission the owner has granted. */
export function staffNavGroups(permissions: readonly string[] | undefined): NavGroup[] {
  const extra = (Object.keys(GRANTABLE_PAGES) as Array<keyof typeof GRANTABLE_PAGES>).filter((page) =>
    permissions?.includes(GRANTABLE_PAGES[page]),
  );
  return extra.length === 0 ? STAFF_NAV_GROUPS : [...STAFF_NAV_GROUPS, { label: "Business", items: extra }];
}

export function ownerPageTitle(segment: string | undefined): string | undefined {
  return segment && segment in OWNER_PAGES ? OWNER_PAGES[segment as OwnerPageKey].title : undefined;
}
