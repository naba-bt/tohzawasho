// lib/audit/activity-query.ts
// The URL is the state of an Activity page (docs/plans/audit-logging.md, 9.1): `?tab=&where=&by=&group=&from=&to=&outcome=&cursor=`.
// Every value is validated here, on the server, against what THIS viewer may use. Unknown values are ignored; a value outside the
// viewer's scope is dropped, never reported, so a page never confirms that something else exists. Pure.
import { AUDIT_GROUPS, eventDef, type AuditGroup } from "@/lib/audit/events";
import { authorizedCategories, visibleActions, type AuditViewer } from "@/lib/audit/policy";
import { decodeCursor } from "@/lib/audit/query-cursor";
import { ROLE_SCOPE, isRole } from "@/lib/auth/permissions";
import { addZonedDays, parseZonedDate, zonedDayKey } from "@/lib/utils/timezone";

export type ActivityTab = "activity" | "security";

export interface ActivityQuery {
  tab: ActivityTab;
  /** Platform viewers: "all", "platform" or a restaurant id. Always "all" for a restaurant viewer. */
  where: string;
  /** "", "team", "staff" or an account id. */
  by: string;
  group: string;
  outcome: string;
  /** YYYY-MM-DD in the app's time zone, or "" for no lower bound. */
  from: string;
  to: string;
  /** True when `from` is the 30-day default rather than something the URL said. */
  fromIsDefault: boolean;
  cursor: string;
}

type SearchParams = Record<string, string | string[] | undefined>;
const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const DEFAULT_RANGE_DAYS = 30;
export const MAX_RANGE_DAYS = 366;

function validDay(value: string | undefined): string {
  if (!value || !DAY.test(value)) return "";
  const t = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(value) ? value : "";
}

/** The groups this viewer has any visible event in, in the registry's order. */
export function visibleGroups(viewer: AuditViewer): AuditGroup[] {
  const seen = new Set<AuditGroup>();
  for (const action of visibleActions(viewer, "audit")) {
    const group = eventDef(action)?.group;
    if (group) seen.add(group);
  }
  return (Object.keys(AUDIT_GROUPS) as AuditGroup[]).filter((g) => seen.has(g));
}

export function parseActivityQuery(params: SearchParams, viewer: AuditViewer, now: Date = new Date()): ActivityQuery {
  const categories = authorizedCategories(viewer);
  const platform = isRole(viewer.role) && ROLE_SCOPE[viewer.role] === "platform";

  // A hand-edited tab the viewer may not open falls back to the one they may.
  const wantsSecurity = first(params.tab) === "security";
  const tab: ActivityTab = wantsSecurity && categories.includes("security") ? "security" : categories.includes("audit") ? "activity" : "security";

  let where = "all";
  const rawWhere = first(params.where);
  if (platform && rawWhere) where = rawWhere === "platform" ? "platform" : UUID.test(rawWhere) ? rawWhere.toLowerCase() : "all";

  const rawBy = first(params.by);
  const by = rawBy === "team" || rawBy === "staff" ? rawBy : rawBy && UUID.test(rawBy) ? rawBy.toLowerCase() : "";

  const rawGroup = first(params.group);
  const group = tab === "activity" && rawGroup && visibleGroups(viewer).includes(rawGroup as AuditGroup) ? rawGroup : "";

  const rawOutcome = first(params.outcome);
  const outcome = rawOutcome === "success" || rawOutcome === "denied" || rawOutcome === "failed" ? rawOutcome : "";

  // Default range: the last 30 days, when the URL says nothing about the range. `from=` (empty) means "no lower bound".
  let from = validDay(first(params.from));
  let to = validDay(first(params.to));
  let fromIsDefault = false;
  if (params.from === undefined && params.to === undefined) {
    from = zonedDayKey(addZonedDays(now, -DEFAULT_RANGE_DAYS));
    fromIsDefault = true;
  }
  if (from && to && from > to) [from, to] = [to, from];
  if (from && to) {
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
    if (days > MAX_RANGE_DAYS) from = zonedDayKey(addZonedDays(parseZonedDate(to), -MAX_RANGE_DAYS));
  }

  const rawCursor = first(params.cursor);
  const cursor = rawCursor && decodeCursor(rawCursor) ? rawCursor : "";

  return { tab, where, by, group, outcome, from, to, fromIsDefault, cursor };
}

/** The query string for a state. Defaults are left out; the cursor is left out unless asked for. */
export function activityQueryString(query: ActivityQuery, overrides: Partial<ActivityQuery> = {}): string {
  const q = { ...query, ...overrides };
  const params = new URLSearchParams();
  if (q.tab === "security") params.set("tab", "security");
  if (q.where !== "all") params.set("where", q.where);
  if (q.by) params.set("by", q.by);
  if (q.group) params.set("group", q.group);
  if (q.outcome) params.set("outcome", q.outcome);
  if (!q.fromIsDefault) {
    params.set("from", q.from);
    if (q.to || !q.from) params.set("to", q.to);
  } else if (q.to) {
    params.set("from", q.from);
    params.set("to", q.to);
  }
  if (q.cursor) params.set("cursor", q.cursor);
  return params.toString();
}

export interface ActivityChip {
  key: "where" | "by" | "group" | "outcome" | "range";
  label: string;
  /** The query string without just this filter. */
  without: string;
}

/** One removable chip per active filter. `names` turns an id into a name (restaurants, accounts); unknown ids are not shown. */
export function activityChips(query: ActivityQuery, names: { where?: Record<string, string>; by?: Record<string, string> } = {}): ActivityChip[] {
  const chips: ActivityChip[] = [];
  const drop = (o: Partial<ActivityQuery>) => activityQueryString(query, { ...o, cursor: "" });
  if (query.where === "platform") chips.push({ key: "where", label: "Where: the platform itself", without: drop({ where: "all" }) });
  else if (query.where !== "all" && names.where?.[query.where]) chips.push({ key: "where", label: `Where: ${names.where[query.where]}`, without: drop({ where: "all" }) });
  if (query.by === "team") chips.push({ key: "by", label: "Done by: Tho Zawa Sho team", without: drop({ by: "" }) });
  else if (query.by === "staff") chips.push({ key: "by", label: "Done by: restaurant staff", without: drop({ by: "" }) });
  else if (query.by && names.by?.[query.by]) chips.push({ key: "by", label: `Done by: ${names.by[query.by]}`, without: drop({ by: "" }) });
  if (query.group && Object.hasOwn(AUDIT_GROUPS, query.group)) chips.push({ key: "group", label: `What: ${AUDIT_GROUPS[query.group as AuditGroup]}`, without: drop({ group: "" }) });
  if (query.outcome) chips.push({ key: "outcome", label: `Result: ${query.outcome}`, without: drop({ outcome: "" }) });
  if (!query.fromIsDefault || query.to) {
    const label = query.from && query.to ? `${query.from} to ${query.to}` : query.from ? `From ${query.from}` : query.to ? `Until ${query.to}` : "Any date";
    chips.push({ key: "range", label, without: drop({ from: "", to: "", fromIsDefault: true }) });
  }
  return chips;
}
