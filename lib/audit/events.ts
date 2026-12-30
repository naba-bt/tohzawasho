// lib/audit/events.ts
// The registry of every audit event: the one place that says what an event is called, which category it is in, who may
// see it, which fields it may carry, and how it reads on a screen (docs/plans/audit-logging.md, sections 5 to 9).
//
// Pure data, with no database and no Next imports, so the writer, the reader, the screens and the tests share it.
//
// RULES THIS FILE KEEPS
//   - ALLOWLIST. An action that is not here cannot be written and is never shown. The `action` column has no CHECK, so
//     this list (and the test over it) is what stops a typo becoming a new event.
//   - FIELDS. `changes` and `detail` may carry only the keys listed for the action. Anything else is dropped by
//     lib/audit/envelope.ts, so a field gets in only when someone adds it here on purpose, where a reviewer sees it.
//   - VIEWERS. Who sees an event is a property of the event, not of the screen (see `viewerCanSee`).
//   - Legacy names. account_audit_log and permission_audit_log are mapped to these names by the audit_feed view
//     (db/local/057_audit_log.sql, plan 4.1). Their events are registered here, even though their writers have not moved.
import type { Permission } from "@/lib/auth/permissions";

export type AuditCategory = "audit" | "security";

/** The groups the Activity screens filter and badge by (plan 9.1). Security events have none: they have their own tab. */
export const AUDIT_GROUPS = {
  money: "Money",
  menu: "Menu",
  tables: "Tables and QR",
  settings: "Settings",
  accounts: "Accounts and access",
  service: "Orders and service",
  platform: "Platform decisions",
} as const;
export type AuditGroup = keyof typeof AUDIT_GROUPS;

export interface EventDef {
  category: AuditCategory;
  /** null for security events */
  group: AuditGroup | null;
  /** What `target_type` holds for this event. */
  target?: string;
  /** Keys `changes` may carry. A value is `{ from, to }` or a single primitive such as `true`. */
  changes?: readonly string[];
  /** Keys `detail` may carry. */
  detail?: readonly string[];
  /** A platform admin holding platform:audit.view may see it (a fixed list of three events, plan section 8). */
  platformAdmin?: true;
  /**
   * A restaurant admin holding audit:view may see it only while they also hold this permission. No value means the
   * event is never shown to a restaurant admin (accounts, grants, tax, payment QR, security).
   */
  adminSeeWith?: Permission;
  /** A restaurant owner holding access-log:view may see this security event (staff sign-ins and failures only). */
  ownerSecurity?: true;
  /**
   * One line, without the actor ("raised Momo..."): the screen puts the actor in front. Tokens: {target},
   * {changes.<key>.from}, {changes.<key>.to}, {detail.<key>}. A test checks every token names an allowed key.
   */
  template: string;
}

const def = (d: EventDef): EventDef => d;

export const AUDIT_EVENTS = {
  // ===== Platform decisions ===================================================================================
  "signup.approve": def({
    category: "audit", group: "platform", target: "signup_request", platformAdmin: true,
    detail: ["business_name", "user_deleted"],
    template: "approved the signup of {detail.business_name}",
  }),
  "signup.reject": def({
    category: "audit", group: "platform", target: "signup_request", platformAdmin: true,
    detail: ["business_name", "reason", "user_deleted"],
    template: "rejected the signup of {detail.business_name}",
  }),
  "restaurant.features.update": def({
    category: "audit", group: "platform", target: "restaurant", platformAdmin: true,
    changes: ["customer_ordering"],
    template: "changed customer ordering for {target} from {changes.customer_ordering.from} to {changes.customer_ordering.to}",
  }),
  "restaurant.suspend": def({
    category: "audit", group: "platform", target: "restaurant", detail: ["reason"],
    template: "suspended {target}",
  }),
  "restaurant.reinstate": def({
    category: "audit", group: "platform", target: "restaurant", detail: ["reason"],
    template: "reinstated {target}",
  }),
  "audit.export": def({
    category: "audit", group: "platform", detail: ["rows", "group", "from", "to", "where"],
    template: "exported the activity log ({detail.rows} rows)",
  }),

  // The restaurant's own subscription (docs/plans/subscription-plans.md, 12.7), decided by us and seen by its owner.
  "subscription.invoice.issue": def({
    category: "audit", group: "platform", target: "invoice",
    changes: ["amount"], detail: ["kind", "plan", "period", "covers_from", "covers_to", "reason"],
    template: "issued the subscription invoice {target} for {changes.amount.to}",
  }),
  "subscription.invoice.void": def({
    category: "audit", group: "platform", target: "invoice", changes: ["amount"], detail: ["reason"],
    template: "cancelled the subscription invoice {target}",
  }),
  "subscription.payment.record": def({
    category: "audit", group: "platform", target: "invoice", changes: ["amount", "method", "paid_until"],
    template: "recorded a subscription payment of {changes.amount.to} ({changes.method.to}) for {target}",
  }),
  "subscription.payment.reverse": def({
    category: "audit", group: "platform", target: "invoice", changes: ["amount", "paid_until"], detail: ["reason"],
    template: "took back the subscription payment of {changes.amount.to} for {target}",
  }),
  "subscription.plan.change": def({
    category: "audit", group: "platform", target: "restaurant", changes: ["plan"],
    template: "moved {target} from {changes.plan.from} to {changes.plan.to}",
  }),
  "subscription.change.request": def({
    category: "audit", group: "platform", target: "restaurant", changes: ["plan", "period"],
    template: "chose {changes.plan.to}, {changes.period.to} for the next renewal of {target}",
  }),
  "subscription.extend": def({
    category: "audit", group: "platform", target: "subscription_extension", changes: ["paid_until"], detail: ["days", "reason"],
    template: "changed the end date of {target} from {changes.paid_until.from} to {changes.paid_until.to}",
  }),
  "subscription.extend.reverse": def({
    category: "audit", group: "platform", target: "subscription_extension", changes: ["paid_until"], detail: ["reason"],
    template: "changed the end date of {target} back to {changes.paid_until.to}",
  }),
  "subscription.expire": def({
    category: "audit", group: "platform", target: "restaurant", detail: ["paid_until"],
    template: "ended the access of {target}, which was paid until {detail.paid_until}",
  }),

  // ===== Money ================================================================================================
  "payment.record": def({
    category: "audit", group: "money", target: "payment", adminSeeWith: "payment:history",
    changes: ["amount", "method", "payment_mode", "split_strategy"], detail: ["table", "session_id", "order_id"],
    template: "recorded a payment of {changes.amount.to} ({changes.method.to}) for {target}",
  }),
  "payment.combined.record": def({
    category: "audit", group: "money", target: "payment", adminSeeWith: "payment:history",
    changes: ["amount", "method"], detail: ["tables", "table_count"],
    template: "recorded one payment of {changes.amount.to} ({changes.method.to}) for {target}",
  }),
  "payment.combined.payer.update": def({
    category: "audit", group: "money", target: "payment", adminSeeWith: "payment:history",
    changes: ["method"], detail: ["tables", "fields"],
    template: "corrected the payer of a combined payment for {target}",
  }),
  "payment.update": def({
    category: "audit", group: "money", target: "payment", adminSeeWith: "payment:history",
    changes: ["amount", "method", "status", "payment_mode", "split_strategy"], detail: ["table", "order_id"],
    template: "corrected a payment for {target}",
  }),
  "day.close": def({
    category: "audit", group: "money", target: "business_day", adminSeeWith: "day:close",
    detail: ["label", "opened_at", "closed_at", "revenue", "cash", "bank", "orders", "closed_by", "counted_cash", "difference"],
    template: "closed {target}: revenue {detail.revenue} (cash {detail.cash}, bank {detail.bank})",
  }),
  "day.reopen": def({
    category: "audit", group: "money", target: "business_day",
    detail: ["label", "opened_at", "closed_at", "revenue", "cash", "bank", "orders", "closed_by"],
    template: "reopened {target}, closed by {detail.closed_by} with revenue {detail.revenue}",
  }),
  "payment.participant.update": def({
    category: "audit", group: "money", target: "payment", adminSeeWith: "payment:history",
    changes: ["amount", "method", "status"], detail: ["table", "participant", "fields"],
    template: "corrected one share of a payment for {target}",
  }),
  // Reserved for the billing work (#157 to #159): the new code writes them from day one.
  "payment.discount.apply": def({
    category: "audit", group: "money", target: "payment", adminSeeWith: "payment:history",
    changes: ["amount"], detail: ["reason"],
    template: "applied a discount of {changes.amount.to} to {target}",
  }),
  "payment.refund": def({
    category: "audit", group: "money", target: "payment", adminSeeWith: "payment:history",
    changes: ["amount"], detail: ["reason"],
    template: "refunded {changes.amount.to} on {target}",
  }),

  // ===== Menu =================================================================================================
  "menu.category.create": def({
    category: "audit", group: "menu", target: "menu_category", adminSeeWith: "menu:view",
    changes: ["name", "display_order"], template: "created the category {target}",
  }),
  "menu.category.update": def({
    category: "audit", group: "menu", target: "menu_category", adminSeeWith: "menu:view",
    changes: ["name", "display_order"], template: "changed the category {target}",
  }),
  "menu.category.delete": def({
    category: "audit", group: "menu", target: "menu_category", adminSeeWith: "menu:view", detail: ["items"],
    template: "deleted the category {target}",
  }),
  "menu.item.create": def({
    category: "audit", group: "menu", target: "menu_item", adminSeeWith: "menu:view",
    changes: ["name", "price", "category", "hidden", "available", "sizes", "image"],
    template: "added {target} to the menu",
  }),
  "menu.item.update": def({
    category: "audit", group: "menu", target: "menu_item", adminSeeWith: "menu:view",
    changes: ["name", "price", "category", "hidden", "available", "sizes", "image"],
    template: "changed {target}",
  }),
  "menu.item.delete": def({
    category: "audit", group: "menu", target: "menu_item", adminSeeWith: "menu:view",
    template: "removed {target} from the menu",
  }),
  "packaging.option.create": def({
    category: "audit", group: "menu", target: "packaging_option", adminSeeWith: "menu:view",
    changes: ["name", "price"], template: "added {target} to the packaging list",
  }),
  "packaging.option.update": def({
    category: "audit", group: "menu", target: "packaging_option", adminSeeWith: "menu:view",
    changes: ["name", "price"], template: "changed the packaging {target}",
  }),
  "packaging.option.delete": def({
    category: "audit", group: "menu", target: "packaging_option", adminSeeWith: "menu:view",
    template: "removed {target} from the packaging list",
  }),
  "menu.setup.complete": def({
    category: "audit", group: "menu", adminSeeWith: "menu:view", detail: ["items"],
    template: "finished the menu setup ({detail.items} dishes)",
  }),

  // ===== Tables and QR ========================================================================================
  "table.create": def({
    category: "audit", group: "tables", target: "table", adminSeeWith: "table:manage",
    changes: ["name", "active"], template: "added {target}",
  }),
  "table.update": def({
    category: "audit", group: "tables", target: "table", adminSeeWith: "table:manage",
    changes: ["name", "active"], template: "changed {target}",
  }),
  "table.delete": def({
    category: "audit", group: "tables", target: "table", adminSeeWith: "table:manage",
    template: "removed {target}",
  }),
  // Its own entry on purpose: the printed QR code stops working.
  "table.qr.replace": def({
    category: "audit", group: "tables", target: "table", adminSeeWith: "table:manage",
    template: "replaced the QR code of {target}",
  }),
  "qr-card.style.update": def({
    category: "audit", group: "tables", adminSeeWith: "qr-card:edit",
    changes: ["changed"], template: "changed the QR card design",
  }),

  // ===== Settings =============================================================================================
  // Tax and the payment QR are owner-only permissions (finance-settings:manage): a restaurant admin never sees them here.
  "settings.tax.update": def({
    category: "audit", group: "settings", changes: ["gst_rate", "service_charge_rate", "gst_number"],
    template: "changed the tax settings",
  }),
  "settings.payment-qr.update": def({
    category: "audit", group: "settings", changes: ["changed"],
    template: "changed the payment QR code",
  }),
  "settings.stations.update": def({
    category: "audit", group: "settings", adminSeeWith: "settings:manage",
    changes: ["separate_bar", "bar_categories"], template: "changed the kitchen and bar setup",
  }),
  "settings.waiter-call.update": def({
    category: "audit", group: "settings", adminSeeWith: "waiter-call:configure",
    changes: ["enabled"], template: "changed waiter calls from {changes.enabled.from} to {changes.enabled.to}",
  }),
  "settings.ordering.pause": def({
    category: "audit", group: "settings", adminSeeWith: "settings:manage",
    template: "paused customer ordering",
  }),
  "settings.ordering.resume": def({
    category: "audit", group: "settings", adminSeeWith: "settings:manage",
    template: "resumed customer ordering",
  }),

  // ===== Accounts and access (owner and super admin only; a restaurant admin never sees these) ================
  "account.create": def({
    category: "audit", group: "accounts", target: "user", changes: ["role"], detail: ["via", "invite"],
    template: "created the account {target} as {changes.role.to}",
  }),
  "account.remove": def({
    category: "audit", group: "accounts", target: "user", changes: ["role"],
    template: "removed the account {target}",
  }),
  "account.role.change": def({
    category: "audit", group: "accounts", target: "user", changes: ["role"],
    template: "changed the role of {target} from {changes.role.from} to {changes.role.to}",
  }),
  "account.employer.change": def({
    category: "audit", group: "accounts", target: "user",
    template: "moved {target} to another restaurant",
  }),
  "account.password.reset": def({
    category: "audit", group: "accounts", target: "user",
    template: "reset the password of {target}",
  }),
  "account.username.change": def({
    category: "audit", group: "accounts", target: "user", detail: ["from", "to"],
    template: "changed the username of {target} from {detail.from} to {detail.to}",
  }),
  "account.profile.update": def({
    category: "audit", group: "accounts", detail: ["fields"],
    template: "updated the restaurant profile",
  }),
  "account.password.change": def({
    category: "audit", group: "accounts",
    template: "changed their own password",
  }),
  "invite.create": def({
    category: "audit", group: "accounts", target: "user", changes: ["role"],
    template: "invited {target} as {changes.role.to}",
  }),
  "invite.resend": def({
    category: "audit", group: "accounts", target: "user", changes: ["role"],
    template: "sent {target} a new invitation link",
  }),
  "invite.revoke": def({
    category: "audit", group: "accounts", target: "user", changes: ["role"],
    template: "cancelled the invitation for {target}",
  }),
  "permission.grant": def({
    category: "audit", group: "accounts", target: "permission", detail: ["role", "permission"],
    template: "turned on {detail.permission} for {detail.role}",
  }),
  "permission.revoke": def({
    category: "audit", group: "accounts", target: "permission", detail: ["role", "permission"],
    template: "turned off {detail.permission} for {detail.role}",
  }),

  // ===== Service overrides ====================================================================================
  "session.close": def({
    category: "audit", group: "service", target: "table", adminSeeWith: "session:write-off", detail: ["table"],
    template: "closed {target}",
  }),
  "session.write-off": def({
    category: "audit", group: "service", target: "table", adminSeeWith: "session:write-off",
    changes: ["amount"], detail: ["table", "note"],
    template: "wrote off {changes.amount.to} on {target}",
  }),
  "session.guest.remove": def({
    category: "audit", group: "service", target: "table", adminSeeWith: "session:write-off", detail: ["table"],
    template: "removed a guest from {target}",
  }),
  "session.phones.unblock": def({
    category: "audit", group: "service", target: "table", adminSeeWith: "session:write-off", detail: ["table"],
    template: "let blocked phones back in at {target}",
  }),
  "session.first-order.decide": def({
    category: "audit", group: "service", target: "table", adminSeeWith: "session:answer", detail: ["table", "decision"],
    template: "{detail.decision} a first order at {target}",
  }),
  "session.large-order.decide": def({
    category: "audit", group: "service", target: "table", adminSeeWith: "session:answer", detail: ["table", "decision"],
    template: "{detail.decision} a large order at {target}",
  }),
  "session.resume.decide": def({
    category: "audit", group: "service", target: "table", adminSeeWith: "session:answer", detail: ["table", "decision"],
    template: "{detail.decision} a request to continue at {target}",
  }),
  "session.join.decide": def({
    category: "audit", group: "service", target: "table", adminSeeWith: "session:answer", detail: ["table", "decision"],
    template: "{detail.decision} a request to join {target}",
  }),
  "session.next-group.seat": def({
    category: "audit", group: "service", target: "table", adminSeeWith: "session:write-off", detail: ["table"],
    template: "seated the next group at {target}",
  }),
  "session.table.empty": def({
    category: "audit", group: "service", target: "table", adminSeeWith: "session:write-off", detail: ["table"],
    template: "marked {target} as empty",
  }),
  "order.update": def({
    category: "audit", group: "service", target: "order", adminSeeWith: "order:edit",
    changes: ["total", "table", "lines_added", "lines_removed", "packaging_waived", "packaging_amount"], detail: ["added", "removed", "table", "added_with_status"],
    template: "edited an order at {target}",
  }),
  "order.packaging.waive": def({
    category: "audit", group: "service", target: "order", adminSeeWith: "order:edit",
    template: "waived the packaging on a takeaway for {target}",
  }),
  "order.table.switch": def({
    category: "audit", group: "service", target: "order", adminSeeWith: "order:edit",
    changes: ["table"], template: "moved an order from {changes.table.from} to {changes.table.to}",
  }),
  "order.cancel": def({
    category: "audit", group: "service", target: "order", adminSeeWith: "session:write-off", detail: ["table"],
    template: "cancelled an order at {target}",
  }),
  "order.line.cancel": def({
    category: "audit", group: "service", target: "order", adminSeeWith: "session:write-off", detail: ["table", "dish"],
    template: "cancelled a dish at {target}",
  }),
  "station.lines.undo": def({
    category: "audit", group: "service", target: "order", adminSeeWith: "station:advance", detail: ["table", "lines"],
    template: "undid a dish move at {target}",
  }),
  "station.lines.back": def({
    category: "audit", group: "service", target: "order", adminSeeWith: "station:advance", detail: ["table", "lines"],
    template: "moved a dish back at {target}",
  }),
  "order.serve.undo": def({
    category: "audit", group: "service", target: "order", adminSeeWith: "order:serve", detail: ["table", "lines"],
    template: "undid serving at {target}",
  }),
  // After a move to Basic, where no Orders page is left to serve them from (docs/plans/subscription-plans.md, 6.6).
  "order.settle.serve": def({
    category: "audit", group: "service", target: "order", adminSeeWith: "order:serve", detail: ["table", "lines"],
    template: "marked dishes as served to settle the bill of {target}",
  }),

  // ===== Security and access (category 'security'; plan 5.3) ==================================================
  "auth.login.success": def({
    category: "security", group: null, ownerSecurity: true, detail: ["method"],
    template: "signed in with {detail.method}",
  }),
  "auth.login.failure": def({
    category: "security", group: null, ownerSecurity: true, detail: ["method", "reason", "unknown"],
    template: "could not sign in ({detail.reason})",
  }),
  "auth.login.blocked": def({
    category: "security", group: null, detail: ["throttle", "until"],
    template: "was blocked after too many attempts",
  }),
  "auth.logout": def({ category: "security", group: null, template: "signed out" }),
  "auth.google.link": def({ category: "security", group: null, template: "linked a Google account" }),
  "auth.reauth.success": def({ category: "security", group: null, detail: ["method"], template: "confirmed their identity" }),
  "auth.reauth.failure": def({ category: "security", group: null, detail: ["method", "reason"], template: "failed to confirm their identity" }),
  "auth.password.reset-request": def({ category: "security", group: null, detail: ["unknown"], template: "asked for a password reset" }),
  "auth.password.reset": def({ category: "security", group: null, template: "reset their password" }),
  "auth.invite.accept": def({ category: "security", group: null, detail: ["role"], template: "accepted an invitation" }),
  "auth.recovery": def({ category: "security", group: null, template: "had their account reopened after recovery" }),
  "access.denied": def({
    category: "security", group: null, detail: ["permission"],
    template: "was refused ({detail.permission})",
  }),
} as const satisfies Record<string, EventDef>;

export type AuditAction = keyof typeof AUDIT_EVENTS;

const EVENTS: Readonly<Record<string, EventDef>> = AUDIT_EVENTS;

/** The event's definition, or null when the name is not registered (also for inherited names such as "constructor"). */
export function eventDef(action: string): EventDef | null {
  return Object.hasOwn(EVENTS, action) ? EVENTS[action] : null;
}

export function isAuditAction(action: unknown): action is AuditAction {
  return typeof action === "string" && Object.hasOwn(EVENTS, action);
}

export const AUDIT_ACTIONS = Object.keys(AUDIT_EVENTS) as AuditAction[];

/** Every registered action of one category, optionally narrowed to a group. */
export function actionsOf(category: AuditCategory, group?: AuditGroup): AuditAction[] {
  return AUDIT_ACTIONS.filter((a) => {
    const d = EVENTS[a];
    return d.category === category && (group === undefined || d.group === group);
  });
}

/** The restaurant-scope role prefixes whose events a restaurant never sees by name (plan 6, rule 4). */
export const PLATFORM_ROLES_FOR_MASKING = ["super-admin", "platform-admin"] as const;

/** The pseudo-name an owner sees in place of a platform admin (plan 6, rule 4). */
export const PLATFORM_TEAM_LABEL = "Tho Zawa Sho team";
