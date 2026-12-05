// lib/audit/query.ts
// The read side of the audit log (docs/plans/audit-logging.md, section 8). Who may see which rows is decided HERE, in the
// query and in the returned columns, never by the screen: a screen hides what this refuses, it does not enforce anything.
//
//   - The restaurant always comes from the viewer (the session), never from a filter. A restaurant role can only ever read
//     `business_id = viewer.businessId`.
//   - The audit and security categories are authorized separately. An audit grant never reveals a security row.
//   - What each role sees is a policy over the registry (lib/audit/events.ts): the super admin and an owner see every
//     registered audit event in their scope, a platform admin a fixed list, a restaurant admin only events whose own
//     permission they hold. Unregistered actions (including 'legacy.unmapped') are never returned.
//   - IP and device leave only in a super admin's security projection. Platform staff are masked for restaurants.
//   - Paging is keyset on (at, feed_id), with the exact PostgreSQL timestamp carried as text: the app's timestamptz parser
//     (lib/db/index.ts) rounds to milliseconds, and a cursor built from it would skip rows.
import { pool } from "@/lib/db";
import { canWith, isDelegationEnabled, isRole, ROLE_SCOPE, type Permission } from "@/lib/auth/permissions";
import {
  actionsOf,
  AUDIT_GROUPS,
  eventDef,
  PLATFORM_ROLES_FOR_MASKING,
  PLATFORM_TEAM_LABEL,
  type AuditCategory,
  type AuditGroup,
} from "@/lib/audit/events";

export interface AuditViewer {
  role: string;
  /** The viewer's own restaurant, from the session. Required for a restaurant role. */
  businessId: string | null;
  /** Permissions granted to the viewer's role (defaults are checked separately). Ignored while delegation is off. */
  grants: readonly string[];
}

export interface ActivityFilters {
  category?: AuditCategory;
  /** Platform viewers only: "all", "platform", or a restaurant id. Restaurant viewers cannot widen their scope. */
  where?: string;
  /** "team" (platform staff), "staff" (everyone else), or one account id. */
  by?: string;
  group?: string;
  outcome?: string;
  /** YYYY-MM-DD, UTC. */
  from?: string;
  /** YYYY-MM-DD, UTC, inclusive. */
  to?: string;
  cursor?: string;
  pageSize?: number;
}

export interface ActivityRow {
  feedId: string;
  /** Display time (millisecond precision). Never use it to build a cursor. */
  at: string;
  category: AuditCategory;
  action: string;
  outcome: string;
  actorId: string | null;
  actorRole: string | null;
  actorLabel: string | null;
  businessId: string | null;
  /** The restaurant's name, for platform viewers; null for a deleted restaurant or a restaurant viewer. */
  restaurant: string | null;
  targetType: string | null;
  targetId: string | null;
  targetLabel: string | null;
  changes: Record<string, unknown>;
  detail: Record<string, unknown>;
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
}

export type ActivityResult =
  | { ok: true; rows: ActivityRow[]; nextCursor: string | null }
  | { ok: false; error: "forbidden" | "bad_cursor" };

export const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EXACT_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const FEED_ID = /^(a|acct|perm):[0-9a-f-]{1,40}$/i;

interface Cursor {
  t: string;
  f: string;
}

export const encodeCursor = (c: Cursor): string => Buffer.from(JSON.stringify(c)).toString("base64url");

export function decodeCursor(raw: string): Cursor | null {
  try {
    const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<Cursor>;
    return typeof c.t === "string" && EXACT_TIME.test(c.t) && typeof c.f === "string" && FEED_ID.test(c.f) ? { t: c.t, f: c.f } : null;
  } catch {
    return null;
  }
}

function validDay(value: string | undefined): string | null {
  if (!value || !DAY.test(value)) return null;
  const t = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(value) ? value : null;
}

const pickKeys = (source: Record<string, unknown> | null, allowed: readonly string[] | undefined): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  if (!source || !allowed) return out;
  for (const key of allowed) if (Object.hasOwn(source, key)) out[key] = source[key];
  if (source.truncated === true) out.truncated = true;
  return out;
};

/** The registered actions this viewer may see in one category (the viewer policy, plan section 8, points 3 and 4). */
export function visibleActions(viewer: AuditViewer, category: AuditCategory): string[] {
  if (!isRole(viewer.role)) return [];
  const role = viewer.role;
  const grants = isDelegationEnabled() ? viewer.grants : [];
  if (category === "audit") {
    if (role === "super-admin" || role === "restaurant-owner") return actionsOf("audit");
    if (role === "platform-admin") return actionsOf("audit").filter((a) => eventDef(a)?.platformAdmin === true);
    if (role === "restaurant-admin") {
      return actionsOf("audit").filter((a) => {
        const need = eventDef(a)?.adminSeeWith;
        return need !== undefined && canWith(role, need, grants);
      });
    }
    return [];
  }
  if (role === "super-admin") return actionsOf("security");
  if (role === "restaurant-owner") return actionsOf("security").filter((a) => eventDef(a)?.ownerSecurity === true);
  return [];
}

/** Which categories the viewer's page and security permissions open at all. */
export function authorizedCategories(viewer: AuditViewer): AuditCategory[] {
  if (!isRole(viewer.role)) return [];
  const platform = ROLE_SCOPE[viewer.role] === "platform";
  const grants = isDelegationEnabled() ? viewer.grants : [];
  const auditPermission: Permission = platform ? "platform:audit.view" : "audit:view";
  const securityPermission: Permission = platform ? "platform:security-log.view" : "access-log:view";
  const out: AuditCategory[] = [];
  if (canWith(viewer.role, auditPermission, grants)) out.push("audit");
  if (canWith(viewer.role, securityPermission, grants)) out.push("security");
  return out;
}

export async function listAuditEvents(viewer: AuditViewer, filters: ActivityFilters = {}): Promise<ActivityResult> {
  if (!isRole(viewer.role)) return { ok: false, error: "forbidden" };
  const platform = ROLE_SCOPE[viewer.role] === "platform";
  if (!platform && !viewer.businessId) return { ok: false, error: "forbidden" };

  const authorized = authorizedCategories(viewer);
  const requested: AuditCategory[] = filters.category ? [filters.category] : ["audit", "security"];
  const categories = requested.filter((c) => authorized.includes(c));
  // An explicitly requested category the viewer may not read is refused; an unspecified one simply narrows.
  if (categories.length === 0 || (filters.category && !authorized.includes(filters.category))) return { ok: false, error: "forbidden" };

  const params: unknown[] = [];
  const bind = (value: unknown): string => {
    params.push(value);
    return `$${params.length}`;
  };

  const group: AuditGroup | null = filters.group && Object.hasOwn(AUDIT_GROUPS, filters.group) ? (filters.group as AuditGroup) : null;
  const visible: string[] = [];
  const kinds: string[] = [];
  for (const category of categories) {
    // A group filter is about audit events; asking for a group leaves security out.
    if (group && category === "security") continue;
    let actions = visibleActions(viewer, category);
    if (group) actions = actions.filter((a) => eventDef(a)?.group === group);
    if (actions.length === 0) continue;
    kinds.push(`(f.category = '${category}' AND f.action = ANY(${bind(actions)}::text[]))`);
    visible.push(category);
  }
  if (kinds.length === 0) return { ok: true, rows: [], nextCursor: null };

  const where: string[] = [`(${kinds.join(" OR ")})`];

  if (!platform) {
    where.push(`f.business_id = ${bind(viewer.businessId)}::uuid`);
  } else if (filters.where === "platform") {
    where.push("f.business_id IS NULL");
  } else if (filters.where && UUID.test(filters.where)) {
    where.push(`f.business_id = ${bind(filters.where.toLowerCase())}::uuid`);
  }

  const platformRoles = [...PLATFORM_ROLES_FOR_MASKING];
  if (filters.by === "team") {
    where.push(`f.actor_role = ANY(${bind(platformRoles)}::text[])`);
  } else if (filters.by === "staff") {
    where.push(`(f.actor_role IS NULL OR f.actor_role <> ALL(${bind(platformRoles)}::text[]))`);
  } else if (filters.by && UUID.test(filters.by)) {
    where.push(`f.actor_id = ${bind(filters.by.toLowerCase())}::uuid`);
    // A restaurant can never learn that a particular platform admin acted on it by filtering on that person's id.
    if (!platform) where.push(`(f.actor_role IS NULL OR f.actor_role <> ALL(${bind(platformRoles)}::text[]))`);
  }

  if (filters.outcome && ["success", "denied", "failed"].includes(filters.outcome)) where.push(`f.outcome = ${bind(filters.outcome)}`);
  const from = validDay(filters.from);
  if (from) where.push(`f.at >= ${bind(`${from}T00:00:00Z`)}::timestamptz`);
  const to = validDay(filters.to);
  if (to) where.push(`f.at < ${bind(`${to}T00:00:00Z`)}::timestamptz + interval '1 day'`);

  if (filters.cursor) {
    const cursor = decodeCursor(filters.cursor);
    if (!cursor) return { ok: false, error: "bad_cursor" };
    where.push(`(f.at, f.feed_id COLLATE "C") < (${bind(cursor.t)}::timestamptz, ${bind(cursor.f)}::text COLLATE "C")`);
  }

  const pageSize = Math.min(Math.max(Math.trunc(filters.pageSize ?? DEFAULT_PAGE_SIZE) || DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const limit = bind(pageSize + 1);

  // IP and device leave only in a super admin's security projection (platform scope plus the security-log permission).
  const showNetwork = platform && visible.includes("security") && authorizedCategories(viewer).includes("security");
  const joins = platform
    ? `LEFT JOIN public.business_information b ON b.id = f.business_id LEFT JOIN public.user_profiles up ON up.id = b.user_id`
    : "";

  const { rows } = await pool.query<{
    feed_id: string; at: string; at_exact: string; category: AuditCategory; action: string; outcome: string;
    actor_id: string | null; actor_role: string | null; actor_label: string | null; business_id: string | null;
    restaurant: string | null; target_type: string | null; target_id: string | null; target_label: string | null;
    changes: Record<string, unknown>; detail: Record<string, unknown>; request_id: string | null;
    ip: string | null; user_agent: string | null;
  }>(
    `SELECT f.feed_id, f.at,
            to_char(f.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at_exact,
            f.category, f.action, f.outcome, f.actor_id, f.actor_role, f.actor_label, f.business_id,
            ${platform ? "up.business_name" : "NULL::text"} AS restaurant,
            f.target_type, f.target_id, f.target_label, f.changes, f.detail, f.request_id,
            ${showNetwork ? "f.ip, f.user_agent" : "NULL::text AS ip, NULL::text AS user_agent"}
       FROM public.audit_feed f ${joins}
      WHERE ${where.join(" AND ")}
      ORDER BY f.at DESC, f.feed_id COLLATE "C" DESC
      LIMIT ${limit}`,
    params,
  );

  const page = rows.slice(0, pageSize);
  const out: ActivityRow[] = page.map((r) => {
    const def = eventDef(r.action);
    const platformActor = r.actor_role !== null && (platformRoles as string[]).includes(r.actor_role);
    const masked = !platform && platformActor; // a restaurant never sees a platform admin's identity
    return {
      feedId: r.feed_id,
      at: r.at,
      category: r.category,
      action: r.action,
      outcome: r.outcome,
      actorId: masked ? null : r.actor_id,
      actorRole: masked ? "platform-team" : r.actor_role,
      actorLabel: masked ? PLATFORM_TEAM_LABEL : r.actor_label,
      businessId: r.business_id,
      restaurant: r.restaurant,
      targetType: r.target_type,
      targetId: r.target_id,
      targetLabel: r.target_label,
      // Only what the registry allows for the action, also for rows written before this log existed.
      changes: pickKeys(r.changes, def?.changes),
      detail: pickKeys(r.detail, def?.detail),
      requestId: r.request_id,
      ip: showNetwork ? r.ip : null,
      userAgent: showNetwork ? r.user_agent : null,
    };
  });
  const last = page[page.length - 1];
  const nextCursor = rows.length > pageSize && last ? encodeCursor({ t: last.at_exact, f: last.feed_id }) : null;
  return { ok: true, rows: out, nextCursor };
}
