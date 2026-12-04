// lib/owner/pages.ts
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
  { label: "Restaurant", items: ["settings", "profile"] },
  { label: "Help", items: ["guide"] },
];

// A restaurant admin sees the pages whose server actions accept the admin role (they ask for a permission instead of
// "owner"). All of them do now; a page added later joins this list once its actions are converted, so it never
// shows a restaurant admin only refusals.
export const ADMIN_NAV_GROUPS: NavGroup[] = [
  { label: "Business", items: ["dashboard", "order", "tables", "menu-setup", "employee", "transactions"] },
  { label: "Restaurant", items: ["settings"] },
  { label: "Help", items: ["guide"] },
];

export const STAFF_NAV_GROUPS: NavGroup[] = [{ label: "Service", items: ["order"] }];

export function ownerPageTitle(segment: string | undefined): string | undefined {
  return segment && segment in OWNER_PAGES ? OWNER_PAGES[segment as OwnerPageKey].title : undefined;
}
