// lib/auth/entry-points.ts
// The reviewed list of every server action and API route handler, and how each one decides who may call it.
//
// WHY THIS EXISTS. Authorization has to hold at the data boundary (every action and route), not in the
// proxy or the UI. A new export with no guard is the way holes arrive (the analytics actions once let
// any staff login read revenue). __tests__/entry-points.test.ts scans the code and fails when
//   - an exported server action or route handler is not listed here (or a listed one no longer exists),
//   - an entry marked `permission` does not call requirePermission with that permission,
//   - an entry still marked `legacy` already calls requirePermission (so it must be promoted),
//   - the number of `legacy` or `gap` entries grows.
// It is a ratchet: converting an entry moves it up this file's ladder and never back down.
//
// THE LADDER (each entry is exactly one of):
//   permission  converted: calls requirePermission(<permission>) (directly, or through the named `helper`).
//   legacy      guarded today, but by a role list, an inline role check, or by accident (an owner-only
//               business lookup). `target` is the permission it becomes in phase 1. `how` says what guards it now.
//   gap         a known hole or a missing check, with the issue in words. Fix it, then convert it.
//   delegate    a route that only calls another listed entry; its policy is that entry's.
//   exception   no role guard on purpose, with a reason. `kind` says which reviewed kind:
//                 public     information anyone may read (a menu, health check, a public image)
//                 customer   guest capability: a table QR token or table-session cookie, never a staff login
//                 self       the signed-in user's own account only; the id comes from the session
//                 auth-flow  login, signup, password reset: they exist to run before sign-in
//                 secret     a scheduled job protected by a bearer secret
//
// Ids: `<file>#<exported function>` for actions, `<route file>#<METHOD>` for routes.
import type { Permission } from "@/lib/auth/permissions";

/** A permission that phase 1 still has to add to the map (shown here so nothing is forgotten). */
export type PlannedPermission = `new:${string}`;
type Target = Permission | PlannedPermission;

export type ExceptionKind = "public" | "customer" | "self" | "auth-flow" | "secret";

export type EntryPolicy =
  | { guard: "permission"; permission: Permission; helper?: string }
  | { guard: "legacy"; target: Target | readonly Target[]; how: string }
  | { guard: "gap"; target: Target | readonly Target[]; issue: string }
  | { guard: "delegate"; to: string; calls: readonly string[] }
  | { guard: "exception"; kind: ExceptionKind; reason: string };

const P = (permission: Permission, helper?: string): EntryPolicy => ({ guard: "permission", permission, helper });
const L = (target: Target | readonly Target[], how: string): EntryPolicy => ({ guard: "legacy", target, how });
const G = (target: Target | readonly Target[], issue: string): EntryPolicy => ({ guard: "gap", target, issue });
const D = (to: string, ...calls: string[]): EntryPolicy => ({ guard: "delegate", to, calls });
const X = (kind: ExceptionKind, reason: string): EntryPolicy => ({ guard: "exception", kind, reason });

const OWNER_ROLE = "requireRole(OWNER_ONLY)";
const IMPLICIT_OWNER =
  "implicit: resolves the business through getOwnedBusinessId (aliased as getCurrentUserBusinessId), so it works for the owner alone by accident";
const IMPLICIT_ANY_STAFF =
  "implicit: getCurrentUserBusinessId resolves the business for any signed-in profile with an employer, whatever its role";
const TABLE_TOKEN = "table QR token in the URL";
const SESSION_COOKIE = "the guest's table-session cookie";

const A = "lib/actions";

export const ENTRY_POLICIES: Record<string, EntryPolicy> = {
  // ===== server actions ======================================================================
  // --- admin (platform) ---
  [`${A}/admin/actions.ts#setRestaurantCustomerOrdering`]: L("restaurant:features.manage", "requireRole(SUPER_ADMIN_ONLY)"),

  // --- analytics ---
  [`${A}/analytics/actions.ts#getRevenueAnalytics`]: P("analytics:view", "requireAnalyticsAccess"),
  [`${A}/analytics/actions.ts#getMenuItemAnalytics`]: P("analytics:view", "requireAnalyticsAccess"),
  [`${A}/analytics/actions.ts#getPeakHoursAnalytics`]: P("analytics:view", "requireAnalyticsAccess"),
  [`${A}/analytics/actions.ts#getItemCombinations`]: P("analytics:view", "requireAnalyticsAccess"),

  // --- auth ---
  [`${A}/auth/actions.ts#loginAction`]: X("auth-flow", "sign-in form; runs before there is a session"),
  [`${A}/auth/actions.ts#signupAction`]: X("auth-flow", "restaurant signup form; runs before there is a session"),
  [`${A}/auth/actions.ts#completeFirstLoginAction`]: X(
    "self",
    "forwards to /api/auth/complete-first-login, which changes only the signed-in user's own flag and ignores the id it is given",
  ),
  [`${A}/auth/actions.ts#forgotPasswordAction`]: X("auth-flow", "password reset request; rate limited, runs before sign-in"),
  [`${A}/auth/actions.ts#verifyOtpAction`]: X("auth-flow", "password reset code check; runs before sign-in"),
  [`${A}/auth/actions.ts#resetPasswordAction`]: X("auth-flow", "password reset with a verified code; runs before sign-in"),

  // --- onboarding (the owner's first business setup, before a business exists) ---
  [`${A}/business/actions.ts#completeBusinessSetupAction`]: L("new:business.setup", "authentication only (auth.getUser); the role is not checked in the action"),
  [`${A}/information-setup/action.ts#setupBusinessAction`]: L("new:business.setup", "form action for the first business setup; the guard is in the route it posts to"),

  // --- employees (staff accounts) ---
  [`${A}/employee/actions.ts#getWaiters`]: L("staff:manage", "inline owner role check (getOwnerBusinessId)"),
  [`${A}/employee/actions.ts#createWaiter`]: L("staff:manage", "inline owner role check (getOwnerBusinessId)"),
  [`${A}/employee/actions.ts#deleteWaiter`]: L("staff:manage", "inline owner role check; the target is checked against the owner's business first"),
  [`${A}/employee/actions.ts#updateWaiterUsername`]: L("staff:manage", "inline owner role check; the target is checked against the owner's business before the login email changes (fixed: it used to change the login first)"),
  [`${A}/employee/actions.ts#updateWaiterPassword`]: L("staff:manage", "inline owner role check; the target is checked against the owner's business before the password changes"),

  // --- menu ---
  [`${A}/menu/actions.ts#uploadMenuItemImage`]: P("menu:edit"),
  [`${A}/menu/actions.ts#checkMenuSetupStatus`]: P("menu:view"),
  [`${A}/menu/actions.ts#createMenuCategory`]: P("menu:edit"),
  [`${A}/menu/actions.ts#getMenuCategories`]: P("menu:view"),
  [`${A}/menu/actions.ts#updateMenuCategory`]: P("menu:edit"),
  [`${A}/menu/actions.ts#deleteMenuCategory`]: P("menu:edit"),
  [`${A}/menu/actions.ts#createMenuItem`]: P("menu:edit"),
  [`${A}/menu/actions.ts#getMenuItems`]: P("menu:view"),
  [`${A}/menu/actions.ts#updateMenuItem`]: P("menu:edit"),
  [`${A}/menu/actions.ts#deleteMenuItem`]: P("menu:edit"),
  [`${A}/menu/actions.ts#completeMenuSetup`]: P("menu:edit"),
  [`${A}/menu/actions.ts#getCompleteMenu`]: P("menu:view"),
  [`${A}/menu/actions.ts#getMenuSetupBootstrap`]: D(`${A}/menu/actions.ts#checkMenuSetupStatus`, "checkMenuSetupStatus", "getCompleteMenu"),

  // --- orders ---
  [`${A}/order/actions.ts#searchMenuItems`]: L("order:view", IMPLICIT_ANY_STAFF),
  [`${A}/order/actions.ts#getTablesWithOrderStatus`]: L("order:view", IMPLICIT_ANY_STAFF),
  [`${A}/order/actions.ts#getBusinessIdForClient`]: L("order:view", IMPLICIT_ANY_STAFF),
  [`${A}/order/actions.ts#getOrderPageBootstrap`]: D(`${A}/order/actions.ts#getTablesWithOrderStatus`, "getTablesWithOrderStatus"),
  [`${A}/order/actions.ts#getOrder`]: L("order:view", IMPLICIT_ANY_STAFF),
  [`${A}/order/actions.ts#createOrder`]: L("order:create", "requireRole(OWNER_OR_WAITER)"),
  [`${A}/order/actions.ts#updateOrder`]: L("order:edit", "requireRole(OWNER_OR_WAITER)"),
  [`${A}/order/actions.ts#switchOrderTable`]: L("order:edit", "requireRole(OWNER_OR_WAITER)"),
  [`${A}/order/actions.ts#updateItemStatus`]: L("order:item-status", "business from getCurrentUserBusinessId, then the role is read and station rules are applied inside"),

  // --- payments ---
  [`${A}/payment/actions.ts#recordPayment`]: L("payment:record", OWNER_ROLE),
  [`${A}/payment/actions.ts#updatePayment`]: L("payment:record", OWNER_ROLE),
  [`${A}/payment/actions.ts#updatePaymentParticipant`]: L("payment:record", OWNER_ROLE),
  [`${A}/payment/actions.ts#getPaymentHistory`]: L("payment:history", OWNER_ROLE),
  [`${A}/payment/actions.ts#getReceiptData`]: L("receipt:view", "inline check: role must be restaurant-owner or waiter"),

  // --- profile and sidebar (own account) ---
  [`${A}/profile/actions.ts#getProfileData`]: X("self", "reads the signed-in user's own profile; the id comes from the session"),
  [`${A}/profile/actions.ts#updateProfileData`]: L("settings:manage", "auth.getUser, then the business through the owner-only helper (aliased); edits the business details"),
  [`${A}/profile/actions.ts#changePassword`]: X("self", "changes the signed-in user's own password after the old one is confirmed"),
  [`${A}/user/actions.ts#getSidebarData`]: X("self", "reads the signed-in user's own role and business for the menu"),

  // --- push ---
  [`${A}/push/actions.ts#getPushConfig`]: L("push:receive", "requireRole(PUSH_ROLES)"),
  [`${A}/push/actions.ts#isPushSubscribed`]: L("push:receive", "requireRole(PUSH_ROLES)"),
  [`${A}/push/actions.ts#savePushSubscription`]: L("push:receive", "requireRole(PUSH_ROLES)"),
  [`${A}/push/actions.ts#removePushSubscription`]: L("push:receive", "requireRole(PUSH_ROLES)"),
  [`${A}/push/actions.ts#sendPushTest`]: L("push:receive", "requireRole(PUSH_ROLES)"),

  // --- qr card ---
  [`${A}/qr-card/actions.ts#getQrCardEditorData`]: L("qr-card:edit", OWNER_ROLE),
  [`${A}/qr-card/actions.ts#saveQrCardStyle`]: L("qr-card:edit", OWNER_ROLE),

  // --- table sessions (the owner's cards: join, resume, large orders, close, write off) ---
  [`${A}/session/actions.ts#getSessionBoard`]: L("session:manage", `${OWNER_ROLE} in the file's guard helper`),
  [`${A}/session/actions.ts#answerFirstOrder`]: L("session:manage", `${OWNER_ROLE} in the file's guard helper`),
  [`${A}/session/actions.ts#answerLargeOrder`]: L("session:manage", `${OWNER_ROLE} in the file's guard helper`),
  [`${A}/session/actions.ts#answerResume`]: L("session:manage", `${OWNER_ROLE} in the file's guard helper`),
  [`${A}/session/actions.ts#answerJoin`]: L("session:manage", `${OWNER_ROLE} in the file's guard helper`),
  [`${A}/session/actions.ts#removeGuest`]: L("session:manage", `${OWNER_ROLE} in the file's guard helper`),
  [`${A}/session/actions.ts#closeTable`]: L("session:manage", `${OWNER_ROLE} in the file's guard helper`),
  [`${A}/session/actions.ts#unblockPhones`]: L("session:manage", `${OWNER_ROLE} in the file's guard helper`),
  [`${A}/session/actions.ts#cancelOrder`]: L("session:manage", `${OWNER_ROLE} in the file's guard helper`),
  [`${A}/session/actions.ts#nobodyAtThisTable`]: L("session:manage", `${OWNER_ROLE} in the file's guard helper`),
  [`${A}/session/actions.ts#writeOffUnpaidTab`]: L("session:manage", `${OWNER_ROLE} in the file's guard helper`),

  // --- settings ---
  [`${A}/settings/actions.ts#getTaxSettings`]: L("order:view", IMPLICIT_ANY_STAFF),
  [`${A}/settings/actions.ts#updateTaxSettings`]: L("settings:manage", OWNER_ROLE),
  [`${A}/settings/actions.ts#getPaymentQr`]: L("order:view", IMPLICIT_ANY_STAFF),
  [`${A}/settings/actions.ts#updatePaymentQr`]: L("settings:manage", IMPLICIT_OWNER),
  [`${A}/settings/actions.ts#getStationSettings`]: L("settings:manage", OWNER_ROLE),
  [`${A}/settings/actions.ts#updateStationSettings`]: L("settings:manage", OWNER_ROLE),
  [`${A}/settings/actions.ts#getCustomerOrdering`]: L("settings:manage", OWNER_ROLE),
  [`${A}/settings/actions.ts#setOrderingPaused`]: L("settings:manage", OWNER_ROLE),

  // --- stations ---
  [`${A}/station/actions.ts#getStationQueue`]: L("station:view", "requireRole(STATION_SCREEN_ROLES) in stationCaller"),
  [`${A}/station/actions.ts#advanceLines`]: L("station:advance", "requireRole(STATION_SCREEN_ROLES) in stationCaller"),
  [`${A}/station/actions.ts#undoLines`]: L("station:advance", "requireRole(STATION_SCREEN_ROLES) in stationCaller"),
  [`${A}/station/actions.ts#serveTable`]: L("order:serve", "requireRole(OWNER_OR_WAITER)"),
  [`${A}/station/actions.ts#undoServe`]: L("order:serve", "requireRole(OWNER_OR_WAITER)"),

  // --- tables and QR codes ---
  [`${A}/table/actions.ts#getTables`]: L("table:manage", IMPLICIT_OWNER),
  [`${A}/table/actions.ts#createTable`]: L("table:manage", IMPLICIT_OWNER),
  [`${A}/table/actions.ts#updateTable`]: L("table:manage", IMPLICIT_OWNER),
  [`${A}/table/actions.ts#deleteTable`]: L("table:manage", IMPLICIT_OWNER),
  [`${A}/table/actions.ts#replaceTableQR`]: L("table:manage", IMPLICIT_OWNER),
  [`${A}/table/actions.ts#generateTableQRCode`]: L("table:manage", IMPLICIT_OWNER),
  [`${A}/table/actions.ts#generateTableQRCodeWithTemplate`]: L("table:manage", IMPLICIT_OWNER),
  [`${A}/table/actions.ts#getMenuPreviewData`]: L("menu:view", OWNER_ROLE),
  [`${A}/table/actions.ts#resolveTableToken`]: X("customer", `reads what a guest scanning a QR needs, from ${TABLE_TOKEN}`),
  [`${A}/table/actions.ts#getTableTokenByIds`]: X("customer", `returns the QR token of a table the caller names; the token is what the QR already shows (to be reviewed: who may ask)`),
  [`${A}/table/actions.ts#getPublicMenuDataByToken`]: X("public", `the public menu behind a QR, from ${TABLE_TOKEN}`),
  [`${A}/table/actions.ts#getPublicMenuData`]: X("public", "the public menu of one restaurant (menu and prices are public to guests)"),
  [`${A}/table/actions.ts#getPublicRestaurantMenu`]: X("public", "the public menu of one restaurant (menu and prices are public to guests)"),

  // --- waiter calls ---
  [`${A}/waiter-call/actions.ts#answerWaiterCall`]: L("waiter-call:answer", "requireRole(OWNER_OR_WAITER)"),
  [`${A}/waiter-call/actions.ts#getWaiterCallSetting`]: L("settings:manage", OWNER_ROLE),
  [`${A}/waiter-call/actions.ts#setWaiterCallEnabled`]: L("settings:manage", OWNER_ROLE),

  // ===== API routes ==========================================================================
  // --- platform admin ---
  ["app/api/admin/dashboard-stats/route.ts#GET"]: L("platform:dashboard.view", "inline check: role super-admin and approved"),
  ["app/api/admin/restaurants/route.ts#GET"]: L("restaurant:list", "inline check: role super-admin and approved"),
  ["app/api/admin/restaurants/route.ts#PATCH"]: L(["restaurant:features.manage", "restaurant:suspend"], "inline check: role super-admin and approved"),
  ["app/api/admin/signup-requests/route.ts#GET"]: L("signup:review", "inline check: role super-admin and approved"),
  ["app/api/admin/signup-requests/route.ts#POST"]: L("signup:review", "inline check: role super-admin and approved"),

  // --- analytics ---
  ["app/api/analytics/revenue/route.ts#GET"]: D(`${A}/analytics/actions.ts#getRevenueAnalytics`, "getRevenueAnalytics"),
  ["app/api/analytics/menu-items/route.ts#GET"]: D(`${A}/analytics/actions.ts#getMenuItemAnalytics`, "getMenuItemAnalytics"),
  ["app/api/analytics/peak-hours/route.ts#GET"]: D(`${A}/analytics/actions.ts#getPeakHoursAnalytics`, "getPeakHoursAnalytics"),
  ["app/api/analytics/item-combinations/route.ts#GET"]: D(`${A}/analytics/actions.ts#getItemCombinations`, "getItemCombinations"),
  ["app/api/analytics/dashboard/route.ts#GET"]: D(`${A}/analytics/actions.ts#getRevenueAnalytics`, "loadDashboardAnalytics"),
  ["app/api/analytics/dashboard/stream/route.ts#GET"]: G(
    "analytics:view",
    "any signed-in profile with a business (kitchen and bar included) can subscribe to analytics-updated pings; the event carries no figures, only 'refetch'",
  ),
  ["app/api/analytics/dashboard/stream/route.ts#POST"]: G(
    "analytics:view",
    "any signed-in profile with a business can trigger an analytics-updated ping for the whole restaurant's open dashboards",
  ),

  // --- auth ---
  ["app/api/auth/login/route.ts#POST"]: X("auth-flow", "sign-in; rate limited, runs before there is a session"),
  ["app/api/auth/logout/route.ts#POST"]: X("self", "ends the caller's own session"),
  ["app/api/auth/me/route.ts#GET"]: X("self", "returns the signed-in user's own profile and role"),
  ["app/api/auth/signup/route.ts#POST"]: X("auth-flow", "restaurant signup; creates a pending account, runs before sign-in"),
  ["app/api/auth/forgot-password/route.ts#POST"]: X("auth-flow", "password reset request; rate limited"),
  ["app/api/auth/verify-reset-otp/route.ts#POST"]: X("auth-flow", "password reset code check; rate limited"),
  ["app/api/auth/reset-password/route.ts#POST"]: X("auth-flow", "password reset with a verified code"),
  ["app/api/auth/complete-first-login/route.ts#POST"]: X("self", "changes only the signed-in user's own first-login flag; never an id from the request"),
  ["app/api/auth/google/start/route.ts#GET"]: X("auth-flow", "sends a signed-out visitor to Google; creates a one-use flow bound to this browser; rate limited, off unless GOOGLE_LOGIN_ENABLED"),
  ["app/api/auth/google/callback/route.ts#GET"]: X("auth-flow", "Google's return: needs the one-use state and this browser's flow cookie, verifies the ID token, then links or signs in an EXISTING account by Google's sub; creates no account"),
  ["app/api/auth/google/link/route.ts#POST"]: X("self", "the signed-in user links Google to their own account after re-entering their password; the id comes from the session and the password check shares the sign-in throttle"),
  ["app/api/auth/google/status/route.ts#GET"]: X("self", "tells the signed-in user whether Google is available to them and whether it is linked; the id comes from the session"),
  ["app/api/auth/providers/route.ts#GET"]: X("public", "tells the login page whether to show the Google button; a yes or no, nothing about the settings behind it"),
  ["app/api/auth/cleanup-expired-tokens/route.ts#POST"]: X("secret", "scheduled housekeeping; needs the CRON_SECRET bearer token and refuses every call when none is configured"),
  ["app/api/auth/cleanup-expired-tokens/route.ts#GET"]: X("secret", "scheduled housekeeping; same CRON_SECRET check as POST"),

  // --- misc ---
  ["app/api/health/route.ts#GET"]: X("public", "health check for the load balancer; returns no data"),
  ["app/api/internal/tick/route.ts#POST"]: X("secret", "scheduler tick; needs the CRON_SECRET bearer token"),
  ["app/api/info-setup/route.ts#POST"]: L("new:business.setup", "inline check: role restaurant-owner and first_login still true"),
  ["app/api/profile/route.ts#GET"]: X("self", "reads the signed-in user's own profile"),
  ["app/api/profile/route.ts#PUT"]: L("settings:manage", "auth.getUser, then its own business lookup; edits the business details"),
  ["app/api/profile/route.ts#POST"]: X("self", "the signed-in user's own account"),
  ["app/api/upload-image/route.ts#POST"]: L(["menu:edit", "new:business.setup"], "requireRole(OWNER_ONLY, { needBusiness: false }), because the first business setup uploads before a business exists"),
  ["app/storage/v1/object/public/[...path]/route.ts#GET"]: X("public", "serves public menu, logo and cover images"),
  ["app/api/r/[businessId]/availability/route.ts#GET"]: X("public", "whether a restaurant takes customer orders; the id in the URL is public (it is in every QR flow)"),

  // --- menu ---
  ["app/api/menu/categories/route.ts#GET"]: D(`${A}/menu/actions.ts#getMenuCategories`, "getMenuCategories"),
  ["app/api/menu/categories/route.ts#POST"]: D(`${A}/menu/actions.ts#createMenuCategory`, "createMenuCategory"),
  ["app/api/menu/categories/[id]/route.ts#PUT"]: D(`${A}/menu/actions.ts#updateMenuCategory`, "updateMenuCategory"),
  ["app/api/menu/categories/[id]/route.ts#DELETE"]: D(`${A}/menu/actions.ts#deleteMenuCategory`, "deleteMenuCategory"),
  ["app/api/menu/complete/route.ts#GET"]: D(`${A}/menu/actions.ts#getCompleteMenu`, "getCompleteMenu"),
  ["app/api/menu/items/route.ts#POST"]: D(`${A}/menu/actions.ts#createMenuItem`, "createMenuItem"),
  ["app/api/menu/items/[id]/route.ts#PUT"]: D(`${A}/menu/actions.ts#updateMenuItem`, "updateMenuItem"),
  ["app/api/menu/items/[id]/route.ts#DELETE"]: D(`${A}/menu/actions.ts#deleteMenuItem`, "deleteMenuItem"),
  ["app/api/menu/setup/route.ts#GET"]: D(`${A}/menu/actions.ts#checkMenuSetupStatus`, "checkMenuSetupStatus"),
  ["app/api/menu/setup/route.ts#POST"]: D(`${A}/menu/actions.ts#completeMenuSetup`, "completeMenuSetup"),

  // --- orders and staff screens ---
  ["app/api/order/[orderId]/route.ts#GET"]: D(`${A}/order/actions.ts#getOrder`, "getOrder"),
  ["app/api/order/[orderId]/route.ts#PATCH"]: D(`${A}/order/actions.ts#updateOrder`, "updateOrder"),
  ["app/api/order/create/route.ts#POST"]: D(`${A}/order/actions.ts#createOrder`, "createOrder"),
  ["app/api/order/update-item-status/route.ts#PATCH"]: D(`${A}/order/actions.ts#updateItemStatus`, "updateItemStatus"),
  ["app/api/orders/stream/route.ts#GET"]: L(
    "order:view",
    "session cookie, business from the profile; any role with a business receives the full order JSON of every change, kitchen and bar included (to be reviewed: what they may see)",
  ),
  ["app/api/staff/attention/route.ts#GET"]: L("order:view", "requireRole(STAFF): owner, waiter, kitchen and bar"),
  ["app/api/staff/order-page/route.ts#GET"]: D(`${A}/order/actions.ts#getOrderPageBootstrap`, "getOrderPageBootstrap"),
  ["app/api/staff/session-board/route.ts#GET"]: D(`${A}/session/actions.ts#getSessionBoard`, "getSessionBoard"),
  ["app/api/staff/station-queue/route.ts#GET"]: D(`${A}/station/actions.ts#getStationQueue`, "getStationQueue"),

  // --- guests (a table QR token or the table-session cookie; never a staff login) ---
  ["app/api/t/[token]/availability/route.ts#GET"]: X("customer", `public facts for a guest scanning a QR, from ${TABLE_TOKEN}`),
  ["app/api/t/[token]/call-identity/route.ts#POST"]: X("customer", `a guest's name for a waiter call, from ${TABLE_TOKEN}`),
  ["app/api/t/[token]/call/route.ts#GET"]: X("customer", `a guest's own waiter call, from ${TABLE_TOKEN} and the guest's cookie`),
  ["app/api/t/[token]/call/route.ts#POST"]: X("customer", `a guest places a waiter call, from ${TABLE_TOKEN}; rate limited`),
  ["app/api/t/[token]/call/route.ts#DELETE"]: X("customer", `a guest cancels their own waiter call, from ${TABLE_TOKEN} and the guest's cookie`),
  ["app/api/t/[token]/draft/route.ts#POST"]: X("customer", `a guest starts an order draft, from ${TABLE_TOKEN}`),
  ["app/api/t/[token]/identity/route.ts#POST"]: X("customer", `a guest's name at the table, from ${TABLE_TOKEN}`),
  ["app/api/t/[token]/join/route.ts#POST"]: X("customer", `a guest asks to join a table, from ${TABLE_TOKEN}`),
  ["app/api/table-session/route.ts#GET"]: X("customer", `a guest reads their table's state, from ${SESSION_COOKIE}`),
  ["app/api/table-session/stream/route.ts#GET"]: X("customer", `live updates for a guest's table, from ${SESSION_COOKIE}`),
  ["app/api/table-session/basket/route.ts#POST"]: X("customer", `a guest adds to the shared basket, from ${SESSION_COOKIE}`),
  ["app/api/table-session/basket/[id]/route.ts#PATCH"]: X("customer", `a guest edits a basket row, from ${SESSION_COOKIE}`),
  ["app/api/table-session/basket/[id]/route.ts#DELETE"]: X("customer", `a guest removes a basket row, from ${SESSION_COOKIE}`),
  ["app/api/table-session/send/route.ts#GET"]: X("customer", `a guest reads the send status, from ${SESSION_COOKIE}`),
  ["app/api/table-session/send/route.ts#POST"]: X("customer", `a guest sends an order round, from ${SESSION_COOKIE}`),
  ["app/api/table-session/resume/route.ts#POST"]: X("customer", `a guest asks to resume a table, from ${SESSION_COOKIE}`),
  ["app/api/table-session/rounds/[id]/undo/route.ts#POST"]: X("customer", `a guest undoes their own round within the undo window, from ${SESSION_COOKIE}`),
  ["app/api/table-session/lines/[id]/cancel/route.ts#POST"]: X("customer", `a guest cancels their own line, from ${SESSION_COOKIE}`),
  ["app/api/table-session/join-requests/[id]/respond/route.ts#POST"]: X("customer", `a seated guest answers another guest's join request, from ${SESSION_COOKIE}`),
  ["app/api/table-session/members/[guestNumber]/remove/route.ts#POST"]: X("customer", `a seated guest removes another guest of the same table, from ${SESSION_COOKIE}`),
};

/** Counts for the ratchet and for progress messages. */
export function summarize(policies: Record<string, EntryPolicy> = ENTRY_POLICIES) {
  const counts = { permission: 0, legacy: 0, gap: 0, delegate: 0, exception: 0 };
  for (const policy of Object.values(policies)) counts[policy.guard] += 1;
  return counts;
}
