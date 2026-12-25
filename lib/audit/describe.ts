// lib/audit/describe.ts
// One event as words (docs/plans/audit-logging.md, section 9.1). The Activity pages, the CSV and the tests all read an event
// through here, so a sentence cannot read one way on screen and another in the export. Pure: no database, no Next imports.
//
//   - A sentence comes from the registry's template for the action ("changed {target}"), with the actor put in front by the
//     caller. It never prints an id, a raw key or JSON: a value that is missing reads "not set", and a restaurant id is
//     never part of a sentence.
//   - Only keys the registry allows for the action are shown (lib/audit/query.ts already drops the rest; this keeps the
//     rule even when someone passes a row from elsewhere).
import { AUDIT_GROUPS, eventDef } from "@/lib/audit/events";
import { PERMISSION_LABELS } from "@/lib/auth/permission-labels";
import type { DelegablePermission } from "@/lib/auth/permissions";
import type { Plan } from "@/lib/plans/prices";
import { dayText, PLAN_NAMES } from "@/lib/plans/words";
import { APP_TIME_ZONE } from "@/lib/utils/timezone";

/** What the describer needs of a row: a subset of ActivityRow from lib/audit/query.ts. */
export interface DescribableRow {
  action: string;
  category?: string;
  outcome?: string;
  actorLabel?: string | null;
  actorRole?: string | null;
  targetLabel?: string | null;
  restaurant?: string | null;
  businessId?: string | null;
  changes: Record<string, unknown>;
  detail: Record<string, unknown>;
}

const ROLE_NAMES: Record<string, string> = {
  "super-admin": "Super admin",
  "platform-admin": "Platform admin",
  "platform-team": "Tho Zawa Sho team",
  "restaurant-owner": "Owner",
  "restaurant-admin": "Restaurant admin",
  waiter: "Waiter",
  kitchen: "Kitchen",
  bar: "Bar",
  system: "System",
};
export const roleLabel = (role: string | null | undefined): string => (role ? (ROLE_NAMES[role] ?? humanize(role)) : "");

const FIELD_LABELS: Record<string, string> = {
  customer_ordering: "Customer ordering",
  gst_rate: "GST",
  gst_number: "GST No",
  service_charge_rate: "Service charge",
  separate_bar: "Separate bar",
  bar_categories: "Bar categories",
  display_order: "Order in the menu",
  lines_added: "Dishes added",
  lines_removed: "Dishes removed",
  payment_mode: "Payment mode",
  split_strategy: "How it was split",
  user_deleted: "Account deleted",
  business_name: "Restaurant",
  order_id: "Order",
  session_id: "Table session",
  throttle: "Limit",
  paid_until: "Paid until",
  covers_from: "From",
  covers_to: "To",
  until: "Lifts at",
};
const humanize = (key: string): string => {
  const text = key.replace(/[._-]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : key;
};
export const fieldLabel = (key: string): string => FIELD_LABELS[key] ?? humanize(key);

const MONEY_KEYS = new Set(["amount", "price", "total"]);
const PERCENT_KEYS = new Set(["gst_rate", "service_charge_rate"]);
const ROLE_KEYS = new Set(["role"]);
/** Plain dates, "2027-04-14". */
const DAY_KEYS = new Set(["paid_until", "covers_from", "covers_to"]);

const formatNu = (n: number) => `Nu. ${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

// Day-close figures are money too, but they have always been exported as bare numbers; only the screen shows them as money.
const SCREEN_MONEY_KEYS = new Set(["revenue", "cash", "bank", "counted_cash", "difference"]);

/**
 * A value as the person would read it. Objects and lists are summarised, never printed as JSON.
 * `screen` is for the Activity screens: money always has two decimals ("Nu. 50.00") and the day-close figures read as money.
 * The CSV and the sentences keep the plain form.
 */
export function formatValue(key: string, value: unknown, screen = false): string {
  if (value === null || value === undefined || value === "") return "not set";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "number") {
    if (screen && (MONEY_KEYS.has(key) || SCREEN_MONEY_KEYS.has(key))) return formatMoney(value);
    if (MONEY_KEYS.has(key)) return formatNu(value);
    if (PERCENT_KEYS.has(key)) return `${value}%`;
    return String(value);
  }
  if (typeof value === "string") {
    if (ROLE_KEYS.has(key)) return roleLabel(value);
    if (DAY_KEYS.has(key) && /^\d{4}-\d{2}-\d{2}$/.test(value)) return dayText(value);
    if (key === "plan") return PLAN_NAMES[value as Plan] ?? value;
    // A permission with no friendly title (one nobody can be granted) is shown as its own name, not re-cased.
    if (key === "permission") return PERMISSION_LABELS[value as DelegablePermission]?.title ?? value;
    // A moment (when a lockout lifts) reads as a date in the restaurants' time zone, not as an ISO string.
    if ((key === "until" || (screen && key.endsWith("_at"))) && !Number.isNaN(Date.parse(value))) {
      return new Date(value).toLocaleString("en-GB", { timeZone: APP_TIME_ZONE, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    }
    if (key === "method" || key === "payment_mode" || key === "split_strategy" || key === "reason") return value.replace(/[_-]+/g, " ");
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "none";
    // A short list of plain words (the profile fields that changed) reads as words; anything else is only counted.
    if (value.length <= 8 && value.every((v) => typeof v === "string" && v.length <= 40)) return (value as string[]).map((v) => v.replace(/[_-]+/g, " ")).join(", ");
    return `${value.length} ${value.length === 1 ? "item" : "items"}`;
  }
  return "changed";
}

const isFromTo = (v: unknown): v is { from?: unknown; to?: unknown } =>
  !!v && typeof v === "object" && !Array.isArray(v) && ("from" in v || "to" in v);

/** The target as named on screen. A missing name reads as the kind of thing, never as an id. */
function targetName(row: DescribableRow): string {
  const label = row.targetLabel?.trim();
  if (label) {
    const def = eventDef(row.action);
    // A permission is stored by its code; show its title.
    if (def?.target === "permission") return PERMISSION_LABELS[label as DelegablePermission]?.title ?? humanize(label);
    return label;
  }
  const kind = eventDef(row.action)?.target;
  return kind ? `this ${kind.replace(/[_-]+/g, " ")}` : "it";
}

// In the middle of a sentence a role reads in lower case ("as waiter"); on its own line it keeps its capital.
const inSentence = (key: string, text: string) => (ROLE_KEYS.has(key) ? text.toLowerCase() : text);

function tokenValue(token: string, row: DescribableRow): string {
  if (token === "target") return targetName(row);
  const [bucket, key, side] = token.split(".");
  if (bucket === "detail") return inSentence(key, formatValue(key, row.detail[key]));
  if (bucket === "changes") {
    const raw = row.changes[key];
    if (isFromTo(raw)) return inSentence(key, formatValue(key, side === "from" ? raw.from : raw.to));
    return side === "from" ? "not set" : inSentence(key, formatValue(key, raw));
  }
  return "";
}

/** The sentence, without the actor: "changed Momo". Unknown actions read as a plain "made a change", never as their code. */
export function describeEvent(row: DescribableRow): string {
  const def = eventDef(row.action);
  if (!def) return "made a change";
  const text = def.template.replace(/\{([^}]+)\}/g, (_, token: string) => tokenValue(token, row));
  return row.outcome === "denied" ? `was refused: ${text}` : row.outcome === "failed" ? `tried to, and failed: ${text}` : text;
}

/** Who did it, in words. */
export function describeActor(row: Pick<DescribableRow, "actorLabel" | "actorRole">): string {
  const label = row.actorLabel?.trim();
  if (label) return label;
  const role = roleLabel(row.actorRole);
  return role || "Someone";
}

export const groupLabel = (action: string): string => {
  const group = eventDef(action)?.group;
  return group ? AUDIT_GROUPS[group] : "";
};

export interface ChangeLine {
  field: string;
  /** null for a plain fact (`{ changed: true }`) */
  from: string | null;
  to: string;
}

/** The before and after lines of the expanded row. Only registry-allowed keys. */
export function changeLines(row: DescribableRow, screen = false): ChangeLine[] {
  const allowed = eventDef(row.action)?.changes ?? [];
  const out: ChangeLine[] = [];
  for (const key of allowed) {
    if (!Object.hasOwn(row.changes, key)) continue;
    const raw = row.changes[key];
    if (isFromTo(raw)) out.push({ field: fieldLabel(key), from: formatValue(key, raw.from, screen), to: formatValue(key, raw.to, screen) });
    else if (key === "changed") continue; // "changed: true" adds nothing the sentence does not say
    else out.push({ field: fieldLabel(key), from: null, to: formatValue(key, raw, screen) });
  }
  return out;
}

export interface DetailLine {
  field: string;
  value: string;
}

/** The allowed detail facts. A key the sentence already prints is still listed: the expanded row is where one looks for it. */
export function detailLines(row: DescribableRow, screen = false): DetailLine[] {
  const allowed = eventDef(row.action)?.detail ?? [];
  const out: DetailLine[] = [];
  for (const key of allowed) {
    if (!Object.hasOwn(row.detail, key)) continue;
    if (key === "session_id" || key === "order_id" || key === "invite") continue; // identifiers: not for reading
    out.push({ field: fieldLabel(key), value: formatValue(key, row.detail[key], screen) });
  }
  return out;
}

/** "Deleted restaurant (a1b2c3d4)" for a restaurant that no longer exists; the name otherwise; "Platform" for no restaurant. */
export function restaurantLabel(row: Pick<DescribableRow, "restaurant" | "businessId">): string {
  if (!row.businessId) return "Platform";
  if (row.restaurant) return row.restaurant;
  return `Deleted restaurant (${row.businessId.slice(0, 8)})`;
}

/** The one-word result of a security row, for the table's badge: text, never colour alone. */
export function securityResult(action: string, outcome?: string): "Signed in" | "Failed" | "Blocked" | "Refused" | "Other" {
  if (action === "auth.login.success") return "Signed in";
  if (action === "auth.login.failure") return "Failed";
  if (action === "auth.login.blocked") return "Blocked";
  if (action === "access.denied" || outcome === "denied") return "Refused";
  return "Other";
}

/** The "reason" column of a security row: the allowed detail facts in one line, or nothing. */
export function securityReason(row: DescribableRow): string {
  return detailLines(row).map((d) => `${d.field}: ${d.value}`).join("; ");
}

// ===== The timeline row (the Activity screens) ==========================================================================
// A short title, the figure that matters on the right, and one quiet note. The CSV keeps the full sentence above; this is only
// for reading on a screen, and every action not named here falls back to that same sentence, so nothing is ever left blank.

export type AmountTone = "in" | "out" | "warn" | "plain" | "muted";

export interface RowHeadline {
  title: string;
  /** The figure to show on the right ("+ Nu. 274.50"), or null. */
  amount: { text: string; tone: AmountTone } | null;
  /** A short line after the actor and time ("Mixed methods"), or "". */
  note: string;
}

/** Money for a headline: always two decimals, so a column of amounts lines up. */
export const formatMoney = (n: number): string =>
  `Nu. ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const sentenceCase = (text: string): string => (text ? text.charAt(0).toUpperCase() + text.slice(1) : text);

function numberOf(row: DescribableRow, bucket: "changes" | "detail", key: string, side: "from" | "to" = "to"): number | null {
  const raw = row[bucket][key];
  const value = isFromTo(raw) ? raw[side] : raw;
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

/** "Table T1", or "Takeaway" for the label "a takeaway"; "" when the row has no target. */
function subjectOf(row: DescribableRow): string {
  const label = row.targetLabel?.trim();
  return label ? sentenceCase(label.replace(/^an? /i, "")) : "";
}

/** "the day of 2026-12-07" reads as "7 Dec 2026"; anything else is shown as it is. */
function dayLabel(row: DescribableRow): string {
  const label = row.targetLabel?.trim() ?? "";
  const iso = /\d{4}-\d{2}-\d{2}/.exec(label)?.[0];
  if (!iso) return sentenceCase(label);
  const at = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(at.getTime()) ? sentenceCase(label) : at.toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
}

function methodNote(row: DescribableRow): string {
  const raw = row.changes.method;
  const method = isFromTo(raw) ? raw.to : raw;
  if (typeof method !== "string" || !method.trim()) return "";
  return method.toLowerCase() === "mixed" ? "Mixed methods" : sentenceCase(method.replace(/[_-]+/g, " "));
}

function dishNote(row: DescribableRow): string {
  const parts: string[] = [];
  for (const [key, verb] of [["lines_added", "Added"], ["lines_removed", "Removed"]] as const) {
    const raw = row.changes[key];
    const list = isFromTo(raw) ? raw.to : raw;
    if (Array.isArray(list) && list.length > 0) parts.push(`${verb} ${formatValue(key, list)}`);
  }
  return parts.join(", ");
}

const withSubject = (title: string, subject: string) => (subject ? `${title} · ${subject}` : title);

export function describeRow(row: DescribableRow): RowHeadline {
  const def = eventDef(row.action);
  // A refused or failed attempt says so first, then what was tried: it must never read like something that happened.
  if (!def || (row.outcome && row.outcome !== "success")) {
    if (!def || !row.outcome) return { title: "Made a change", amount: null, note: "" };
    const tried = sentenceCase(describeEvent({ ...row, outcome: "success" }));
    return { title: `${row.outcome === "denied" ? "Refused" : "Failed"}: ${tried}`, amount: null, note: "" };
  }
  const subject = subjectOf(row);
  const amount = numberOf(row, "changes", "amount");
  switch (row.action) {
    case "payment.record":
    case "payment.combined.record":
      return {
        title: withSubject(row.action === "payment.record" ? "Payment recorded" : "Combined payment recorded", subject),
        amount: amount === null ? null : { text: `+ ${formatMoney(amount)}`, tone: "in" },
        note: methodNote(row),
      };
    case "payment.update":
      return { title: withSubject("Payment corrected", subject), amount: amount === null ? null : { text: formatMoney(amount), tone: "plain" }, note: methodNote(row) };
    case "subscription.payment.record":
      return { title: withSubject("Subscription payment recorded", subject), amount: amount === null ? null : { text: formatMoney(amount), tone: "plain" }, note: methodNote(row) };
    case "subscription.payment.reverse":
      return { title: withSubject("Subscription payment taken back", subject), amount: amount === null ? null : { text: formatMoney(amount), tone: "warn" }, note: "" };
    case "subscription.invoice.issue":
      return { title: withSubject("Subscription invoice issued", subject), amount: amount === null ? null : { text: formatMoney(amount), tone: "muted" }, note: "" };
    case "payment.discount.apply":
      return { title: withSubject("Discount given", subject), amount: amount === null ? null : { text: `− ${formatMoney(amount)}`, tone: "warn" }, note: "" };
    case "payment.refund":
      return { title: withSubject("Refund given", subject), amount: amount === null ? null : { text: `− ${formatMoney(amount)}`, tone: "out" }, note: "" };
    case "session.write-off":
      return { title: withSubject("Bill written off", subject), amount: amount === null ? null : { text: `− ${formatMoney(amount)}`, tone: "out" }, note: "" };
    case "day.close": {
      const revenue = numberOf(row, "detail", "revenue");
      return { title: withSubject("Day closed", dayLabel(row)), amount: revenue === null ? null : { text: formatMoney(revenue), tone: "plain" }, note: "" };
    }
    case "day.reopen":
      return { title: withSubject("Day reopened", dayLabel(row)), amount: null, note: "" };
    case "order.update": {
      const before = numberOf(row, "changes", "total", "from");
      const after = numberOf(row, "changes", "total", "to");
      return {
        title: withSubject("Order edited", subject),
        amount: before !== null && after !== null && before !== after ? { text: `${formatMoney(before)} → ${formatMoney(after).replace("Nu. ", "")}`, tone: "muted" } : null,
        note: dishNote(row),
      };
    }
    default:
      return { title: sentenceCase(describeEvent(row)), amount: null, note: "" };
  }
}
