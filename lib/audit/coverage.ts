// lib/audit/coverage.ts
// For every server action and API route (the ids in lib/auth/entry-points.ts), whether it writes to the audit log
// (docs/plans/audit-logging.md, section 11, test 5). __tests__/audit-coverage.test.ts fails when an entry point is not
// listed here, when a listed one no longer exists, or when an `audited` entry's writer or events do not check out.
// Every entry point is classified for good: there is no "to do later" status (it was the ratchet while the writers were
// converted, and ended with phase 5). A new entry point must be audited, read-only or exempt with a reason.
//
// STATUSES (each entry is exactly one)
//   audited    writes its canonical events. `writer` says how and where:
//                direct   the entry point itself calls recordAudit / recordAuditAfter,
//                service  a service it calls (named in `at` as file#function) does; a chain "a.ts#f>b.ts#g" means the entry
//                         calls f, f calls g, and g writes (an entry may also name the action it delegates to),
//                legacy   the older writers (lib/auth/accounts.ts#audit, grants.ts, invites.ts) whose rows reach the log
//                         through the audit_feed view under the canonical names of plan section 4.1.
//   read-only  reads and nothing else. A static scan flags calls that look like writes; that is a warning to resolve, not
//              proof (helpers can hide a write).
//   exempt     deliberately not an audit event, with the reason in words (plan 5.4).
//
// This is a structural check. It does not prove an event is written, or that it shares the change's transaction: the
// behavioural tests of plan section 11 (test 6) do that for each converted writer.

export type WriterKind = "direct" | "service" | "legacy";

export type Coverage =
  | { status: "audited"; writer: { kind: WriterKind; at: string }; events: readonly string[] }
  | { status: "read-only" }
  | { status: "exempt"; reason: string };

const audited = (kind: WriterKind, at: string, ...events: string[]): Coverage => ({ status: "audited", writer: { kind, at }, events });
const readOnly = (): Coverage => ({ status: "read-only" });
const exempt = (reason: string): Coverage => ({ status: "exempt", reason });

const ROUTINE = "routine order flow (plan 5.4): too frequent to be an audit event; the order and its status history are the record";
const GUEST = "a guest's own table-session action (a customer capability, plan 5.4); the session service keeps its own operational log";
const DEVICE = "a push subscription for the signed-in device; no business data changes";
const JOB = "a scheduled job with no signed-in actor; it keeps its own logs";
const FLOW = "public signup request; the platform decision that follows (signup.approve and signup.reject) is the audited event";
const VERIFY = "checks a reset code and changes nothing; the reset itself is the audited event";
const FIRST = "flips the signed-in user's own first-login flag; no security or business effect";
const START = "starts the Google redirect and changes nothing; the callback is the audited event";
const SETUP = "first business setup, before the restaurant has staff or history; the signup approval is the audited event";
const PROXY = "a thin proxy that posts to the matching /api/auth route; that route writes the security event, so writing one here too would count it twice";
const CHECKOUT_REQUEST = "marks one checkout attempt as cancelled so it cannot be recorded later; no money moves and no bill changes. The payment it would have been is the audited event (payment.record)";
const IMAGE = "stores an uploaded image only; the menu item event records that the image changed";

const H = "lib/auth/google/handlers.ts";
const SEC = "lib/audit/security.ts";
const A = "lib/actions";
const R = "app/api";

export const AUDIT_COVERAGE: Record<string, Coverage> = {
  [`${A}/admin/actions.ts#setRestaurantCustomerOrdering`]: audited("direct", "lib/actions/admin/actions.ts#setRestaurantCustomerOrdering", "restaurant.features.update"),
  [`${A}/analytics/actions.ts#getRevenueAnalytics`]: readOnly(),
  [`${A}/analytics/actions.ts#getMenuItemAnalytics`]: readOnly(),
  [`${A}/analytics/actions.ts#getPeakHoursAnalytics`]: readOnly(),
  [`${A}/analytics/actions.ts#getItemCombinations`]: readOnly(),
  [`${A}/auth/actions.ts#loginAction`]: exempt(PROXY),
  [`${A}/auth/actions.ts#signupAction`]: exempt(FLOW),
  [`${A}/auth/actions.ts#completeFirstLoginAction`]: exempt(FIRST),
  [`${A}/auth/actions.ts#forgotPasswordAction`]: exempt(PROXY),
  [`${A}/auth/actions.ts#verifyOtpAction`]: exempt(VERIFY),
  [`${A}/auth/actions.ts#resetPasswordAction`]: exempt(PROXY),
  [`${A}/business/actions.ts#completeBusinessSetupAction`]: exempt(SETUP),
  [`${A}/information-setup/action.ts#setupBusinessAction`]: exempt(SETUP),
  [`${A}/employee/actions.ts#getWaiters`]: readOnly(),
  [`${A}/employee/actions.ts#createWaiter`]: audited("legacy", "lib/auth/accounts.ts#audit", "account.create"),
  [`${A}/employee/actions.ts#deleteWaiter`]: audited("legacy", "lib/auth/accounts.ts#audit", "account.remove"),
  [`${A}/employee/actions.ts#updateWaiterUsername`]: audited("legacy", "lib/auth/accounts.ts#audit", "account.username.change"),
  [`${A}/employee/actions.ts#updateWaiterPassword`]: audited("legacy", "lib/auth/accounts.ts#audit", "account.password.reset"),
  [`${A}/employee/actions.ts#getAccountHistory`]: readOnly(),
  [`${A}/audit/actions.ts#getPlatformAccountHistory`]: readOnly(),
  [`${A}/audit/actions.ts#getPlatformActivity`]: readOnly(),
  [`${A}/audit/actions.ts#getRestaurantActivity`]: readOnly(),
  [`${A}/rollout/actions.ts#getSignInRollout`]: readOnly(),
  [`${A}/invites/actions.ts#getRestaurantAdmins`]: readOnly(),
  [`${A}/invites/actions.ts#removeRestaurantAdmin`]: audited("legacy", "lib/auth/accounts.ts#audit", "account.remove"),
  [`${A}/invites/actions.ts#getPlatformAdmins`]: readOnly(),
  [`${A}/invites/actions.ts#removePlatformAdmin`]: audited("legacy", "lib/auth/accounts.ts#audit", "account.remove"),
  [`${A}/menu/actions.ts#uploadMenuItemImage`]: exempt(IMAGE),
  [`${A}/menu/actions.ts#checkMenuSetupStatus`]: readOnly(),
  [`${A}/menu/actions.ts#createMenuCategory`]: audited("direct", "lib/actions/menu/actions.ts#createMenuCategory", "menu.category.create"),
  [`${A}/menu/actions.ts#getMenuCategories`]: readOnly(),
  [`${A}/menu/actions.ts#updateMenuCategory`]: audited("direct", "lib/actions/menu/actions.ts#updateMenuCategory", "menu.category.update"),
  [`${A}/menu/actions.ts#deleteMenuCategory`]: audited("direct", "lib/actions/menu/actions.ts#deleteMenuCategory", "menu.category.delete"),
  [`${A}/menu/actions.ts#createMenuItem`]: audited("direct", "lib/actions/menu/actions.ts#createMenuItem", "menu.item.create"),
  [`${A}/menu/actions.ts#getMenuItems`]: readOnly(),
  [`${A}/menu/actions.ts#updateMenuItem`]: audited("direct", "lib/actions/menu/actions.ts#updateMenuItem", "menu.item.update"),
  [`${A}/menu/actions.ts#deleteMenuItem`]: audited("direct", "lib/actions/menu/actions.ts#deleteMenuItem", "menu.item.delete"),
  [`${A}/menu/actions.ts#completeMenuSetup`]: audited("direct", "lib/actions/menu/actions.ts#completeMenuSetup", "menu.setup.complete"),
  [`${A}/menu/actions.ts#getCompleteMenu`]: readOnly(),
  [`${A}/menu/actions.ts#getMenuSetupBootstrap`]: readOnly(),
  [`${A}/order/actions.ts#searchMenuItems`]: readOnly(),
  [`${A}/order/actions.ts#getTablesWithOrderStatus`]: readOnly(),
  [`${A}/order/actions.ts#getBusinessIdForClient`]: readOnly(),
  [`${A}/order/actions.ts#getOrderPageBootstrap`]: readOnly(),
  [`${A}/order/actions.ts#getOrder`]: readOnly(),
  [`${A}/order/actions.ts#createOrder`]: exempt(ROUTINE),
  [`${A}/order/actions.ts#updateOrder`]: audited("service", "lib/orders/service.ts#editStaffOrder", "order.update"),
  [`${A}/order/actions.ts#switchOrderTable`]: audited("direct", "lib/actions/order/actions.ts#switchOrderTable", "order.table.switch"),
  [`${A}/order/actions.ts#updateItemStatus`]: exempt(ROUTINE),
  [`${A}/permissions/actions.ts#getRoleGrants`]: readOnly(),
  [`${A}/permissions/actions.ts#setRoleGrant`]: audited("legacy", "lib/auth/grants.ts#setGrant", "permission.grant", "permission.revoke"),
  [`${A}/permissions/actions.ts#getPlatformGrants`]: readOnly(),
  [`${A}/permissions/actions.ts#setPlatformGrant`]: audited("legacy", "lib/auth/grants.ts#setGrant", "permission.grant", "permission.revoke"),
  [`${A}/payment/actions.ts#getCheckoutQuote`]: readOnly(),
  [`${A}/payment/actions.ts#lookupCheckout`]: readOnly(),
  [`${A}/payment/actions.ts#abandonCheckout`]: exempt(CHECKOUT_REQUEST),
  [`${A}/payment/actions.ts#recordPayment`]: audited("service", "lib/orders/payment.ts#recordOrderPayment", "payment.record", "payment.discount.apply"),
  [`${A}/payment/actions.ts#updatePayment`]: audited("direct", "lib/actions/payment/actions.ts#updatePayment", "payment.update"),
  [`${A}/payment/actions.ts#updatePaymentParticipant`]: audited("direct", "lib/actions/payment/actions.ts#updatePaymentParticipant", "payment.participant.update"),
  [`${A}/payment/actions.ts#canCombineTables`]: readOnly(),
  [`${A}/payment/actions.ts#getCombineOptions`]: readOnly(),
  [`${A}/payment/actions.ts#getCombinedReview`]: readOnly(),
  [`${A}/payment/actions.ts#recordCombined`]: audited("service", "lib/orders/combined-payment.ts#recordCombinedPayment", "payment.combined.record", "payment.discount.apply"),
  [`${A}/payment/actions.ts#updateCombinedPayer`]: audited("service", "lib/orders/combined-payment.ts#updateGroupPayer", "payment.combined.payer.update"),
  [`${A}/payment/actions.ts#getPaymentHistory`]: readOnly(),
  [`${A}/payment/actions.ts#getReceiptData`]: readOnly(),
  [`${A}/profile/actions.ts#getProfileData`]: readOnly(),
  [`${A}/profile/actions.ts#updateProfileData`]: audited("service", "lib/business/profile-update.ts#saveProfile", "account.profile.update"),
  [`${A}/profile/actions.ts#changePassword`]: audited("service", "lib/auth/own-password.ts#changeOwnPassword", "account.password.change"),
  [`${A}/user/actions.ts#getSidebarData`]: readOnly(),
  [`${A}/push/actions.ts#getPushConfig`]: readOnly(),
  [`${A}/push/actions.ts#isPushSubscribed`]: readOnly(),
  [`${A}/push/actions.ts#savePushSubscription`]: exempt(DEVICE),
  [`${A}/push/actions.ts#removePushSubscription`]: exempt(DEVICE),
  [`${A}/push/actions.ts#sendPushTest`]: exempt(DEVICE),
  [`${A}/qr-card/actions.ts#getQrCardEditorData`]: readOnly(),
  [`${A}/qr-card/actions.ts#saveQrCardStyle`]: audited("direct", "lib/actions/qr-card/actions.ts#saveQrCardStyle", "qr-card.style.update"),
  [`${A}/session/actions.ts#getSessionBoard`]: readOnly(),
  [`${A}/session/actions.ts#answerFirstOrder`]: audited("service", "lib/sessions/first-order.ts#decideFirstOrder", "session.first-order.decide"),
  [`${A}/session/actions.ts#answerLargeOrder`]: audited("service", "lib/sessions/rounds.ts#decideLargeOrder", "session.large-order.decide"),
  [`${A}/session/actions.ts#answerResume`]: audited("service", "lib/sessions/resume.ts#decideResume", "session.resume.decide"),
  [`${A}/session/actions.ts#answerJoin`]: audited("service", "lib/sessions/service.ts#decideJoinRequest", "session.join.decide"),
  [`${A}/session/actions.ts#removeGuest`]: audited("service", "lib/sessions/service.ts#removeMember", "session.guest.remove"),
  [`${A}/session/actions.ts#closeTable`]: audited("service", "lib/sessions/service.ts#closeTableSession", "session.close"),
  [`${A}/session/actions.ts#unblockPhones`]: audited("service", "lib/sessions/service.ts#unblockTablePhones", "session.phones.unblock"),
  [`${A}/session/actions.ts#cancelOrder`]: audited("service", "lib/sessions/tab.ts#cancelGroupOrder", "order.cancel"),
  [`${A}/session/actions.ts#nobodyAtThisTable`]: audited("service", "lib/sessions/tab.ts#nobodyAtTable", "session.table.empty"),
  [`${A}/session/actions.ts#seatNextGroup`]: audited("service", "lib/sessions/next-group.ts#seatNextGroup", "session.next-group.seat"),
  [`${A}/session/actions.ts#writeOffUnpaidTab`]: audited("service", "lib/sessions/tab.ts#writeOffTab", "session.write-off"),
  [`${A}/settings/actions.ts#getTaxSettings`]: readOnly(),
  [`${A}/settings/actions.ts#updateTaxSettings`]: audited("direct", "lib/actions/settings/actions.ts#updateTaxSettings", "settings.tax.update"),
  [`${A}/settings/actions.ts#getPaymentQr`]: readOnly(),
  [`${A}/settings/actions.ts#updatePaymentQr`]: audited("direct", "lib/actions/settings/actions.ts#updatePaymentQr", "settings.payment-qr.update"),
  [`${A}/settings/actions.ts#getStationSettings`]: readOnly(),
  [`${A}/settings/actions.ts#updateStationSettings`]: audited("direct", "lib/actions/settings/actions.ts#updateStationSettings", "settings.stations.update"),
  [`${A}/settings/actions.ts#getCustomerOrdering`]: readOnly(),
  [`${A}/settings/actions.ts#setOrderingPaused`]: audited("direct", "lib/actions/settings/actions.ts#setOrderingPaused", "settings.ordering.pause", "settings.ordering.resume"),
  [`${A}/station/actions.ts#getStationQueue`]: readOnly(),
  [`${A}/station/actions.ts#advanceLines`]: exempt(ROUTINE),
  [`${A}/station/actions.ts#undoLines`]: audited("service", "lib/orders/line-moves.ts#undoLineMoves>lib/orders/service.ts#undoStationTicket>lib/orders/service.ts#recordLineChange", "station.lines.undo"),
  [`${A}/station/actions.ts#serveTable`]: exempt(ROUTINE),
  [`${A}/station/actions.ts#undoServe`]: audited("service", "lib/orders/service.ts#unserveLines>lib/orders/service.ts#recordLineChange", "order.serve.undo"),
  [`${A}/table/actions.ts#getTables`]: readOnly(),
  [`${A}/table/actions.ts#createTable`]: audited("direct", "lib/actions/table/actions.ts#createTable", "table.create"),
  [`${A}/table/actions.ts#updateTable`]: audited("direct", "lib/actions/table/actions.ts#updateTable", "table.update"),
  [`${A}/table/actions.ts#deleteTable`]: audited("direct", "lib/actions/table/actions.ts#deleteTable", "table.delete"),
  [`${A}/table/actions.ts#replaceTableQR`]: audited("direct", "lib/actions/table/actions.ts#replaceTableQR", "table.qr.replace"),
  [`${A}/table/actions.ts#generateTableQRCode`]: readOnly(),
  [`${A}/table/actions.ts#generateTableQRCodeWithTemplate`]: readOnly(),
  [`${A}/table/actions.ts#getMenuPreviewData`]: readOnly(),
  [`${A}/table/actions.ts#resolveTableToken`]: readOnly(),
  [`${A}/table/actions.ts#getTableTokenByIds`]: readOnly(),
  [`${A}/table/actions.ts#getPublicMenuDataByToken`]: readOnly(),
  [`${A}/table/actions.ts#getPublicMenuData`]: readOnly(),
  [`${A}/table/actions.ts#getPublicRestaurantMenu`]: readOnly(),
  [`${A}/waiter-call/actions.ts#answerWaiterCall`]: exempt(ROUTINE),
  [`${A}/waiter-call/actions.ts#getWaiterCallSetting`]: readOnly(),
  [`${A}/waiter-call/actions.ts#setWaiterCallEnabled`]: audited("direct", "lib/actions/waiter-call/actions.ts#setWaiterCallEnabled", "settings.waiter-call.update"),
  [`${R}/admin/dashboard-stats/route.ts#GET`]: readOnly(),
  [`${R}/admin/restaurants/route.ts#GET`]: readOnly(),
  [`${R}/admin/restaurants/route.ts#PATCH`]: audited("direct", "app/api/admin/restaurants/route.ts#PATCH", "restaurant.suspend", "restaurant.reinstate"),
  [`${R}/admin/signup-requests/route.ts#GET`]: readOnly(),
  [`${R}/admin/activity/export/route.ts#POST`]: audited("service", "lib/audit/export.ts#exportActivity", "audit.export"),
  [`${R}/admin/signup-requests/route.ts#POST`]: audited("direct", "app/api/admin/signup-requests/route.ts#POST", "signup.approve", "signup.reject"),
  [`${R}/analytics/revenue/route.ts#GET`]: readOnly(),
  [`${R}/analytics/menu-items/route.ts#GET`]: readOnly(),
  [`${R}/analytics/peak-hours/route.ts#GET`]: readOnly(),
  [`${R}/analytics/item-combinations/route.ts#GET`]: readOnly(),
  [`${R}/analytics/dashboard/route.ts#GET`]: readOnly(),
  [`${R}/analytics/dashboard/stream/route.ts#GET`]: readOnly(),
  [`${R}/analytics/dashboard/stream/route.ts#POST`]: readOnly(),
  [`${R}/auth/login/route.ts#POST`]: audited("service", "lib/audit/security.ts#recordLoginFailure", "auth.login.success", "auth.login.failure", "auth.login.blocked"),
  [`${R}/auth/logout/route.ts#POST`]: audited("service", "lib/audit/security.ts#recordLogout", "auth.logout"),
  [`${R}/auth/me/route.ts#GET`]: readOnly(),
  [`${R}/auth/signup/route.ts#POST`]: exempt(FLOW),
  [`${R}/auth/forgot-password/route.ts#POST`]: audited("service", "lib/audit/security.ts#recordPasswordResetRequest", "auth.password.reset-request"),
  [`${R}/auth/verify-reset-otp/route.ts#POST`]: exempt(VERIFY),
  [`${R}/auth/reset-password/route.ts#POST`]: audited("service", "lib/services/password-reset.ts#resetPassword", "auth.password.reset"),
  [`${R}/auth/complete-first-login/route.ts#POST`]: exempt(FIRST),
  [`${R}/invites/restaurant-admin/route.ts#POST`]: audited("legacy", "lib/auth/invites.ts#createInvite", "invite.create"),
  [`${R}/invites/platform-admin/route.ts#POST`]: audited("legacy", "lib/auth/invites.ts#createInvite", "invite.create"),
  [`${R}/auth/signup/google/route.ts#POST`]: exempt(FLOW),
  [`${R}/auth/google/reauth/route.ts#POST`]: exempt(START),
  [`${R}/auth/google/start/route.ts#GET`]: exempt(START),
  [`${R}/auth/google/callback/route.ts#GET`]: audited("service", `${H}#handleGoogleCallback>${H}#completeSignIn>${SEC}#recordLoginFailure`, "auth.login.success", "auth.login.failure", "auth.google.link", "auth.invite.accept", "auth.reauth.success", "auth.reauth.failure"),
  [`${R}/auth/google/link/route.ts#POST`]: audited("service", `${H}#linkGoogleAccount>lib/auth/reauth.ts#confirmPassword>${SEC}#recordReauth`, "auth.reauth.success", "auth.reauth.failure"),
  [`${R}/auth/google/status/route.ts#GET`]: readOnly(),
  [`${R}/auth/providers/route.ts#GET`]: readOnly(),
  [`${R}/auth/cleanup-expired-tokens/route.ts#POST`]: exempt(JOB),
  [`${R}/auth/cleanup-expired-tokens/route.ts#GET`]: exempt(JOB),
  [`${R}/health/route.ts#GET`]: readOnly(),
  [`${R}/internal/tick/route.ts#POST`]: exempt(JOB),
  [`${R}/info-setup/route.ts#POST`]: exempt(SETUP),
  [`${R}/profile/route.ts#GET`]: readOnly(),
  [`${R}/profile/route.ts#PUT`]: audited("service", "lib/business/profile-update.ts#saveProfile", "account.profile.update"),
  [`${R}/profile/route.ts#POST`]: audited("service", "lib/auth/own-password.ts#changeOwnPassword", "account.password.change"),
  [`${R}/upload-image/route.ts#POST`]: exempt(IMAGE),
  [`app/storage/v1/object/public/[...path]/route.ts#GET`]: readOnly(),
  [`${R}/r/[businessId]/availability/route.ts#GET`]: readOnly(),
  [`${R}/menu/categories/route.ts#GET`]: readOnly(),
  [`${R}/menu/categories/route.ts#POST`]: audited("service", "lib/actions/menu/actions.ts#createMenuCategory", "menu.category.create"),
  [`${R}/menu/categories/[id]/route.ts#PUT`]: audited("service", "lib/actions/menu/actions.ts#updateMenuCategory", "menu.category.update"),
  [`${R}/menu/categories/[id]/route.ts#DELETE`]: audited("service", "lib/actions/menu/actions.ts#deleteMenuCategory", "menu.category.delete"),
  [`${R}/menu/complete/route.ts#GET`]: readOnly(),
  [`${R}/menu/items/route.ts#POST`]: audited("service", "lib/actions/menu/actions.ts#createMenuItem", "menu.item.create"),
  [`${R}/menu/items/[id]/route.ts#PUT`]: audited("service", "lib/actions/menu/actions.ts#updateMenuItem", "menu.item.update"),
  [`${R}/menu/items/[id]/route.ts#DELETE`]: audited("service", "lib/actions/menu/actions.ts#deleteMenuItem", "menu.item.delete"),
  [`${R}/menu/setup/route.ts#GET`]: readOnly(),
  [`${R}/menu/setup/route.ts#POST`]: audited("service", "lib/actions/menu/actions.ts#completeMenuSetup", "menu.setup.complete"),
  [`${R}/order/[orderId]/route.ts#GET`]: readOnly(),
  [`${R}/order/[orderId]/route.ts#PATCH`]: audited("service", "lib/actions/order/actions.ts#updateOrder>lib/orders/service.ts#editStaffOrder", "order.update"),
  [`${R}/order/create/route.ts#POST`]: exempt(ROUTINE),
  [`${R}/order/update-item-status/route.ts#PATCH`]: exempt(ROUTINE),
  [`${R}/orders/stream/route.ts#GET`]: readOnly(),
  [`${R}/staff/attention/route.ts#GET`]: readOnly(),
  [`${R}/staff/order-page/route.ts#GET`]: readOnly(),
  [`${R}/staff/session-board/route.ts#GET`]: readOnly(),
  [`${R}/staff/station-queue/route.ts#GET`]: readOnly(),
  [`${R}/t/[token]/availability/route.ts#GET`]: readOnly(),
  [`${R}/t/[token]/call-identity/route.ts#POST`]: exempt(GUEST),
  [`${R}/t/[token]/call/route.ts#GET`]: readOnly(),
  [`${R}/t/[token]/call/route.ts#POST`]: exempt(GUEST),
  [`${R}/t/[token]/call/route.ts#DELETE`]: exempt(GUEST),
  [`${R}/t/[token]/draft/route.ts#POST`]: exempt(GUEST),
  [`${R}/t/[token]/identity/route.ts#POST`]: exempt(GUEST),
  [`${R}/t/[token]/join/route.ts#POST`]: exempt(GUEST),
  [`${R}/table-session/route.ts#GET`]: readOnly(),
  [`${R}/table-session/stream/route.ts#GET`]: readOnly(),
  [`${R}/table-session/basket/route.ts#POST`]: exempt(GUEST),
  [`${R}/table-session/basket/[id]/route.ts#PATCH`]: exempt(GUEST),
  [`${R}/table-session/basket/[id]/route.ts#DELETE`]: exempt(GUEST),
  [`${R}/table-session/send/route.ts#GET`]: readOnly(),
  [`${R}/table-session/send/route.ts#POST`]: exempt(GUEST),
  [`${R}/table-session/resume/route.ts#POST`]: exempt(GUEST),
  [`${R}/table-session/rounds/[id]/undo/route.ts#POST`]: exempt(GUEST),
  [`${R}/table-session/lines/[id]/cancel/route.ts#POST`]: exempt("a guest's or captain's own cancellation of a line they sent while it is still Sent (a customer capability, plan 5.4); the session service keeps its own record (table_session_events line_cancelled). Staff cancel through cancelPendingLine, which writes order.line.cancel"),
  [`${R}/table-session/join-requests/[id]/respond/route.ts#POST`]: exempt(GUEST),
  [`${R}/table-session/members/[guestNumber]/remove/route.ts#POST`]: exempt(GUEST),
};
