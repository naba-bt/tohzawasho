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

const formatNu = (n: number) => `Nu. ${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

/** A value as the person would read it. Objects and lists are summarised, never printed as JSON. */
export function formatValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "not set";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "number") {
    if (MONEY_KEYS.has(key)) return formatNu(value);
    if (PERCENT_KEYS.has(key)) return `${value}%`;
    return String(value);
  }
  if (typeof value === "string") {
    if (ROLE_KEYS.has(key)) return roleLabel(value);
    // A permission with no friendly title (one nobody can be granted) is shown as its own name, not re-cased.
    if (key === "permission") return PERMISSION_LABELS[value as DelegablePermission]?.title ?? value;
    // A moment (when a lockout lifts) reads as a date in the restaurants' time zone, not as an ISO string.
    if (key === "until" && !Number.isNaN(Date.parse(value))) {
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
export function changeLines(row: DescribableRow): ChangeLine[] {
  const allowed = eventDef(row.action)?.changes ?? [];
  const out: ChangeLine[] = [];
  for (const key of allowed) {
    if (!Object.hasOwn(row.changes, key)) continue;
    const raw = row.changes[key];
    if (isFromTo(raw)) out.push({ field: fieldLabel(key), from: formatValue(key, raw.from), to: formatValue(key, raw.to) });
    else if (key === "changed") continue; // "changed: true" adds nothing the sentence does not say
    else out.push({ field: fieldLabel(key), from: null, to: formatValue(key, raw) });
  }
  return out;
}

export interface DetailLine {
  field: string;
  value: string;
}

/** The allowed detail facts. A key the sentence already prints is still listed: the expanded row is where one looks for it. */
export function detailLines(row: DescribableRow): DetailLine[] {
  const allowed = eventDef(row.action)?.detail ?? [];
  const out: DetailLine[] = [];
  for (const key of allowed) {
    if (!Object.hasOwn(row.detail, key)) continue;
    if (key === "session_id" || key === "order_id" || key === "invite") continue; // identifiers: not for reading
    out.push({ field: fieldLabel(key), value: formatValue(key, row.detail[key]) });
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
