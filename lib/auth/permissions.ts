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
  "platform:permissions.delegate": ["super-admin"], // choose which extra permissions platform admins hold. Never delegable
  "platform:account-audit.view": ["super-admin"], // who changed which account, across every restaurant
  "platform:audit.view": ["super-admin"], // the platform Activity page (docs/plans/audit-logging.md). Delegable to a platform admin: only signup and feature decisions
  "platform:security-log.view": ["super-admin"], // sign-ins, failures and refusals across the platform, with IP and device. Never delegable
  "platform:billing.view": PLATFORM_STAFF, // the platform Billing page: every restaurant's subscription, invoices and payments
  "platform:billing.manage": ["super-admin"], // issue and cancel invoices, record and take back payments, move an end date, change a plan. Delegable
  "platform:signin-rollout.view": ["super-admin"], // who has linked Google and who has not, and which roles still use a password

  // --- Restaurant: setup and settings --------------------------------------------------------
  "menu:view": OWNER_ADMIN,
  "menu:edit": OWNER_ADMIN, // categories, items, images
  "table:manage": OWNER_ADMIN, // tables and their QR codes
  "qr-card:edit": OWNER_ADMIN,
  "settings:manage": OWNER_ADMIN, // stations (separate bar), pausing customer ordering
  "waiter-call:configure": OWNER_ADMIN, // waiter calls on/off. Apart from settings:manage because it is in both plans (lib/plans/features.ts)
  "finance-settings:manage": ["restaurant-owner"], // tax rates and the payment QR: what is charged and where the money goes
  "analytics:view": ["restaurant-owner"], // the Dashboard: revenue and menu analytics. Delegable to a restaurant admin and a waiter, so it is the owner's to hand out
  "staff:manage": OWNER_ADMIN, // waiter, kitchen, bar accounts (who may touch whom: canManageRole)
  "restaurant-admin:manage": ["restaurant-owner"], // create, remove, reset restaurant admins
  "account-audit:view": ["restaurant-owner"], // who changed which account in this restaurant
  "audit:view": ["restaurant-owner"], // the restaurant Activity page. Delegable to a restaurant admin, who then sees only what their own permissions allow
  "access-log:view": ["restaurant-owner"], // staff sign-ins and failures for this restaurant, without IP. Never delegable
  "billing:view": ["restaurant-owner"], // the subscription and its invoices. Reserved for the Billing page (docs/plans/subscription-plans.md)
  "billing:manage": ["restaurant-owner"], // choose, upgrade or cancel the plan. Reserved for the same page
  "permissions:delegate": ["restaurant-owner"], // choose which extra permissions the roles below the owner hold. Never delegable

  // --- Restaurant: service -------------------------------------------------------------------
  "order:view": ALL_BUSINESS, // the order page and what is on it
  "order:create": FRONT_OF_HOUSE,
  "order:edit": FRONT_OF_HOUSE, // edit an order, move it to another table
  "order:serve": FRONT_OF_HOUSE, // mark a table served, and undo it
  "order:add-with-status": OWNER_ADMIN, // add a dish already preparing, ready or served (a wrong plate eaten at another table): it skips the kitchen and changes the bill. Never delegable
  "order:item-status": ALL_BUSINESS, // which statuses each role may set is decided by the order service
  "station:view": STATION_STAFF, // kitchen and bar screens
  "station:advance": STATION_STAFF,
  "session:answer": OWNER_ADMIN, // see the requests board and answer a guest's request to start, join or resume
  "session:write-off": OWNER_ADMIN, // cancel an order, close or clear a table, remove a guest, write off a bill. Never delegable
  "waiter-call:answer": FRONT_OF_HOUSE,
  "payment:record": OWNER_ADMIN,
  "payment:correct": OWNER_ADMIN, // change the bank, journal number or phone of a payment already recorded. Never delegable
  "payment:combine": OWNER_ADMIN, // take one payment for several tables together (billing 4/5). Never delegable
  "payment:discount": OWNER_ADMIN, // give an occasional discount at checkout (billing 5/5). Never delegable
  "payment:history": OWNER_ADMIN,
  "day:close": OWNER_ADMIN, // close the business day from the Revenue card (the counter admin does it). Never delegable
  "day:reopen": ["restaurant-owner"], // reopen the latest closed day, and read the Reopened days list. Never delegable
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

// ---------------------------------------------------------------------------------------------
// Delegation (plan phase 1b): a role hands part of its own power to the roles below it, inside a ceiling set here.
// `can` above stays the defaults and never reads a grant; `canWith` adds the grants. It is not custom roles: the roles
// stay the same and only the permissions listed in DELEGABLE can be granted, only to the roles listed beside them.
// ---------------------------------------------------------------------------------------------

/**
 * The ceiling: permission -> the roles it may be granted to. Anything not here is fixed and can never be granted,
 * whatever is stored (`platform-admin:manage`, `restaurant-admin:manage`, `permissions:delegate` and every
 * permission a role already holds by default). To make something finer delegable (say "write off a bill" apart from
 * "edit an order"), split the permission in the map first, then list it here. A test keeps the dangerous ones out.
 */
export const DELEGABLE = {
  // From the super admin to a platform admin.
  "restaurant:suspend": ["platform-admin"],
  // The Activity page: a platform admin sees only signup and feature decisions, a restaurant admin only the events their own
  // permissions allow. The two security-log permissions are deliberately NOT here: absence is what makes them never delegable.
  "platform:audit.view": ["platform-admin"],
  "platform:billing.manage": ["platform-admin"],
  // From the owner to a restaurant admin. The two billing ones are reserved until the Billing page exists.
  "billing:view": ["restaurant-admin"],
  "billing:manage": ["restaurant-admin"],
  "audit:view": ["restaurant-admin"],
  "analytics:view": ["restaurant-admin", "waiter"], // the Dashboard (revenue); a restaurant admin has it only when the owner allows it
  // From the owner to a waiter.
  "session:answer": ["waiter"], // answering a guest is safe to hand over; writing off a bill (session:write-off) is not
  "payment:record": ["waiter"],
  "payment:history": ["waiter"],
  "table:manage": ["waiter"],
  "menu:edit": ["waiter"],
} as const satisfies Partial<Record<Permission, readonly Role[]>>;

export type DelegablePermission = keyof typeof DELEGABLE;

/** Permissions that come with a granted one because the screen cannot work without them. */
const COMES_WITH: Partial<Record<DelegablePermission, readonly Permission[]>> = {
  "menu:edit": ["menu:view"], // the menu screens read the menu before they change it
};

/** The delegable permissions, for the screens that list them. */
export const DELEGABLE_PERMISSIONS = Object.keys(DELEGABLE) as DelegablePermission[];

export function isDelegable(role: string | null | undefined, permission: string): permission is DelegablePermission {
  if (!isRole(role) || !Object.hasOwn(DELEGABLE, permission)) return false;
  return (DELEGABLE[permission as DelegablePermission] as readonly Role[]).includes(role);
}

/** The permissions that may be granted to `role`, in the order the registry lists them. */
export function delegablePermissionsFor(role: string | null | undefined): DelegablePermission[] {
  return DELEGABLE_PERMISSIONS.filter((p) => isDelegable(role, p));
}

/**
 * The grantable permissions that would give `role` this permission: itself, and any grant it comes with.
 * Empty means no grant can ever give it, so the guard need not look anything up.
 */
export function grantsThatGive(role: string | null | undefined, permission: Permission): DelegablePermission[] {
  return delegablePermissionsFor(role).filter((g) => g === permission || (COMES_WITH[g] ?? []).includes(permission));
}

/** May `role` do `permission`, counting the permissions granted to it? A grant outside the ceiling is ignored. */
export function canWith(role: string | null | undefined, permission: Permission, grants: readonly string[]): boolean {
  if (can(role, permission)) return true;
  return grantsThatGive(role, permission).some((g) => grants.includes(g));
}

/**
 * May this person do it, as a SCREEN decides to show it: from the permission list the server gave them (defaults plus grants)
 * when there is one, else from the role's defaults. A screen that looks only at the defaults hides a granted page. Display only.
 */
export function shows(role: string | null | undefined, effective: readonly string[] | undefined, permission: Permission): boolean {
  return effective ? effective.includes(permission) : can(role, permission);
}

/** Every permission the role holds with these grants: what a screen may show. The server check stays the authority. */
export function effectivePermissions(role: string | null | undefined, grants: readonly string[]): Permission[] {
  return (Object.keys(PERMISSION_ROLES) as Permission[]).filter((p) => canWith(role, p, grants));
}

/** The permission that lets a grantor change grants at all. Platform and restaurant scopes have one each. */
export function delegatePermissionFor(grantor: string | null | undefined): Permission | null {
  if (!isRole(grantor)) return null;
  return ROLE_SCOPE[grantor] === "platform" ? "platform:permissions.delegate" : "permissions:delegate";
}

/**
 * May `grantor` (holding `grantorGrants`) grant `permission` to the role `target`? All four must hold:
 *   - the grantor holds the delegate permission (only the super admin and the owner do, and it is never delegable),
 *   - the grantor manages the target's level (never your own level or above),
 *   - the grantor holds the permission itself now,
 *   - the permission is delegable to that role.
 * The screen and the server action both ask this one function; the action asks again inside its transaction.
 */
export function canGrant(
  grantor: string | null | undefined,
  grantorGrants: readonly string[],
  target: string | null | undefined,
  permission: string,
): permission is DelegablePermission {
  const delegate = delegatePermissionFor(grantor);
  if (!delegate || !can(grantor, delegate)) return false;
  if (!canManageRole(grantor, target)) return false;
  if (!isDelegable(target, permission)) return false;
  return canWith(grantor, permission, grantorGrants);
}

/** Stored grants are honoured only while DELEGATED_PERMISSIONS_ENABLED=true; it doubles as the kill switch. */
export function isDelegationEnabled(): boolean {
  return process.env.DELEGATED_PERMISSIONS_ENABLED === "true";
}
