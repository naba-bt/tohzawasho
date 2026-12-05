// lib/auth/permission-labels.ts
// The words the screens use for each permission an owner (or the super admin) may grant, and for each role they may
// grant to. Pure data, no imports of the server side, so a client component can use it. A test makes sure every
// permission in DELEGABLE has an entry, so a new one cannot reach a screen without words.
import type { DelegablePermission } from "@/lib/auth/permissions";

export interface PermissionLabel {
  title: string;
  /** One plain line: what it lets the person do. */
  description: string;
  /** Money, revenue or a platform-wide effect: the screen asks the owner to confirm before turning it on. */
  warning?: string;
  /** Not offered on a screen yet (nothing in the app asks for it). Still part of the ceiling. */
  hidden?: boolean;
}

export const PERMISSION_LABELS: Record<DelegablePermission, PermissionLabel> = {
  "session:manage": {
    title: "Answer guests and close tables",
    description: "Answer guests' requests to start, join or continue a table, close a table, remove a guest, and cancel an order or write off a bill.",
    warning: "This includes writing off a bill that will not be paid.",
  },
  "payment:record": {
    title: "Record payments",
    description: "Mark an order as paid and correct a payment after it was recorded.",
    warning: "This changes what the restaurant has been paid.",
  },
  "payment:history": {
    title: "See the Transactions page",
    description: "Every payment the restaurant has taken, with banks, amounts and who took them.",
    warning: "This shows the restaurant's takings.",
  },
  "analytics:view": {
    title: "See sales analytics",
    description: "Revenue, best sellers, busy hours and the other numbers on the dashboard.",
    warning: "This shows the restaurant's revenue.",
  },
  "table:manage": {
    title: "Manage tables and QR codes",
    description: "Add, rename, switch off and remove tables, and print their QR codes.",
  },
  "menu:edit": {
    title: "Edit the menu",
    description: "Change categories, dishes, sizes, prices and photos, and mark a dish as sold out.",
  },
  "billing:manage": {
    title: "Manage the subscription",
    description: "Reserved for the billing work.",
    hidden: true,
  },
  "audit:view": {
    title: "See the activity log",
    description:
      "See who changed what in the restaurant: menu, tables, orders, payments you can already see, and settings that are not owner-only. Staff names are shown.",
    warning: "This shows what staff did, by name.",
  },
  "platform:audit.view": {
    title: "See signup and feature decisions",
    description:
      "See the history of signup approvals and rejections and of restaurant feature changes. Not security events, and not who has been given access.",
  },
  "restaurant:suspend": {
    title: "Suspend and reactivate restaurants",
    description: "Stop a restaurant from using the app, and let it back in.",
    warning: "A suspended restaurant is locked out straight away.",
  },
};

export interface RoleLabel {
  title: string;
  /** What the role does without any grant: shown beside the switches so the owner sees the whole picture. */
  by_default: string;
}

export const GRANTEE_LABELS: Record<string, RoleLabel> = {
  waiter: {
    title: "Waiters",
    by_default: "Take and edit orders, mark dishes served, answer table calls and read bills.",
  },
  "restaurant-admin": {
    title: "Restaurant admins",
    by_default: "Run the restaurant day to day: everything you can do, except manage admins, billing and these settings.",
  },
  kitchen: { title: "Kitchen", by_default: "Work the kitchen queue." },
  bar: { title: "Bar", by_default: "Work the bar queue." },
  "platform-admin": {
    title: "Platform admins",
    by_default: "Review signups, see every restaurant and switch its features.",
  },
};

/** The permissions that open the Activity pages. They are offered on the permissions screens only while those pages are switched on. */
const ACTIVITY_PERMISSIONS: readonly DelegablePermission[] = ["audit:view", "platform:audit.view"];

/** Does a permissions screen offer this one? Not when nothing in the app asks for it yet, and not Activity while its pages are off. */
export function isOffered(permission: DelegablePermission, activityEnabled: boolean): boolean {
  if (PERMISSION_LABELS[permission].hidden) return false;
  return activityEnabled || !ACTIVITY_PERMISSIONS.includes(permission);
}
