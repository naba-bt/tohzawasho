// lib/auth/permissions.ts
// The role -> permission map: the one place that says what each role may do.
//
// Pure data and pure functions, with no database and no Next imports, so it can be tested without mocks
// and used from the proxy, server actions, API routes and UI alike. The async guard that reads the
// signed-in user is `requirePermission` in lib/auth/roles.ts.
//
// Rules this file keeps (same as roles.ts):
//   - ALLOWLIST. A role that is not named for a permission gets nothing. An unknown, missing or
//     unreadable role gets nothing for every permission.
//   - SCOPE. Every role is either "platform" (no business) or "business" (exactly one business).
//     A platform role can never hold a business permission, and the other way round. A test enforces it.
//   - The business always comes from the signed-in user, never from the request (see requirePermission).
//
// Role names. The two existing names stay as they are so the proxy, the CHECK constraint and old app
// versions keep working: `super-admin` is the platform owner and `restaurant-owner` the restaurant
// owner. The two new roles follow the same style. Renaming the old ones is a separate, later step.

export const ROLES = [
  "super-admin", // platform owner: everything
  "platform-admin", // platform sub admin: day-to-day work, cannot manage admins or suspend restaurants
  "restaurant-owner", // owns one restaurant
  "restaurant-admin", // restaurant sub admin: runs the restaurant, cannot manage admins or billing
  "waiter",
  "kitchen",
  "bar",
] as const;

export type Role = (typeof ROLES)[number];
export type RoleScope = "platform" | "business";

export const ROLE_SCOPE: Record<Role, RoleScope> = {
  "super-admin": "platform",
  "platform-admin": "platform",
  "restaurant-owner": "business",
  "restaurant-admin": "business",
  waiter: "business",
  kitchen: "business",
  bar: "business",
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------------------------
// Permissions. Format `resource:action`. Group names below are only for reading.
// ---------------------------------------------------------------------------------------------

const PLATFORM_STAFF: readonly Role[] = ["super-admin", "platform-admin"];
const OWNER_ADMIN: readonly Role[] = ["restaurant-owner", "restaurant-admin"];
const FRONT_OF_HOUSE: readonly Role[] = [...OWNER_ADMIN, "waiter"];
const STATION_STAFF: readonly Role[] = [...OWNER_ADMIN, "kitchen", "bar"];
const ALL_BUSINESS: readonly Role[] = [...OWNER_ADMIN, "waiter", "kitchen", "bar"];

export const PERMISSION_ROLES = {
  // --- Platform ------------------------------------------------------------------------------
  "platform:dashboard.view": PLATFORM_STAFF,
  "signup:review": PLATFORM_STAFF, // approve or reject a restaurant's signup request
  "restaurant:list": PLATFORM_STAFF,
  "restaurant:features.manage": PLATFORM_STAFF, // e.g. customer ordering on/off per restaurant
  "restaurant:suspend": ["super-admin"],
  "platform-admin:manage": ["super-admin"], // create, remove, reset platform admins
  "platform:account-audit.view": ["super-admin"], // who changed which account, across every restaurant

  // --- Restaurant: setup and settings --------------------------------------------------------
  "menu:view": OWNER_ADMIN,
  "menu:edit": OWNER_ADMIN, // categories, items, images
  "table:manage": OWNER_ADMIN, // tables and their QR codes
  "qr-card:edit": OWNER_ADMIN,
  "settings:manage": OWNER_ADMIN, // stations (separate bar), pausing customer ordering, waiter calls on/off
  "finance-settings:manage": ["restaurant-owner"], // tax rates and the payment QR: what is charged and where the money goes
  "analytics:view": OWNER_ADMIN, // revenue and menu analytics
  "staff:manage": OWNER_ADMIN, // waiter, kitchen, bar accounts (who may touch whom: canManageRole)
  "restaurant-admin:manage": ["restaurant-owner"], // create, remove, reset restaurant admins
  "account-audit:view": ["restaurant-owner"], // who changed which account in this restaurant
  "billing:manage": ["restaurant-owner"], // reserved for the billing work (#151-#160)

  // --- Restaurant: service -------------------------------------------------------------------
  "order:view": ALL_BUSINESS, // the order page and what is on it
  "order:create": FRONT_OF_HOUSE,
  "order:edit": FRONT_OF_HOUSE, // edit an order, move it to another table
  "order:serve": FRONT_OF_HOUSE, // mark a table served, and undo it
  "order:item-status": ALL_BUSINESS, // which statuses each role may set is decided by the order service
  "station:view": STATION_STAFF, // kitchen and bar screens
  "station:advance": STATION_STAFF,
  "session:manage": OWNER_ADMIN, // answer join/resume requests, close a table, write off a tab
  "waiter-call:answer": FRONT_OF_HOUSE,
  "payment:record": OWNER_ADMIN,
  "payment:history": OWNER_ADMIN,
  "receipt:view": FRONT_OF_HOUSE, // kitchen and bar never see bills
  "push:receive": ALL_BUSINESS,
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSION_ROLES;

/** May `role` do `permission`? False for an unknown, missing or unreadable role. */
export function can(role: string | null | undefined, permission: Permission): boolean {
  if (!isRole(role)) return false;
  return (PERMISSION_ROLES[permission] as readonly Role[]).includes(role);
}

/** Every permission a role holds, for tests and for showing "what can this role do". */
export function permissionsOf(role: Role): Permission[] {
  return (Object.keys(PERMISSION_ROLES) as Permission[]).filter((p) => can(role, p));
}

// ---------------------------------------------------------------------------------------------
// Who may create or manage whom (stops a sub admin promoting itself or removing the owner).
// ---------------------------------------------------------------------------------------------

/** The roles an actor may create, remove or reset the password of. Owners and super admins are never in it. */
const MANAGEABLE_ROLES: Record<Role, readonly Role[]> = {
  "super-admin": ["platform-admin"],
  "platform-admin": [],
  "restaurant-owner": ["restaurant-admin", "waiter", "kitchen", "bar"],
  "restaurant-admin": ["waiter", "kitchen", "bar"],
  waiter: [],
  kitchen: [],
  bar: [],
};

/**
 * May `actor` create, remove or reset a user whose role is `target`?
 * Never true for a user of your own level or above, and never for yourself: a restaurant admin cannot
 * touch another admin or the owner, and an owner account is only created by the signup approval.
 */
export function canManageRole(actor: string | null | undefined, target: string | null | undefined): boolean {
  if (!isRole(actor) || !isRole(target)) return false;
  return MANAGEABLE_ROLES[actor].includes(target);
}

/** Roles that may be created at all right now. The new admin roles stay off until ADMIN_ROLES_ENABLED=true. */
export function isAdminRolesEnabled(): boolean {
  return process.env.ADMIN_ROLES_ENABLED === "true";
}

export function creatableRolesFor(actor: string | null | undefined): Role[] {
  if (!isRole(actor)) return [];
  const roles = MANAGEABLE_ROLES[actor].filter((r) => r !== "bar" || process.env.BAR_ROLE_ENABLED === "true");
  return isAdminRolesEnabled()
    ? [...roles]
    : roles.filter((r) => r !== "platform-admin" && r !== "restaurant-admin");
}
