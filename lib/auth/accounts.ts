// lib/auth/accounts.ts
// Creating, changing and removing the accounts below you: the one place that applies the management rules.
//
// Every function here takes the ACTOR, the result of `requirePermission(...)` (lib/auth/roles.ts): who is
// asking, their role and their restaurant. The restaurant is never taken from the request. Each one:
//   - refuses yourself (nobody changes their own role, removes or resets themselves through these),
//   - refuses a target in another restaurant with the same "not found" as a missing one,
//   - asks `canManageRole` (lib/auth/permissions.ts) about the target's current role AND the requested one,
//     so an admin cannot touch another admin or the owner, and an owner is never touched at all,
//   - re-reads the actor and the target INSIDE the transaction, under a row lock, so a request that was
//     authorised a moment ago cannot act on a role or restaurant that has changed since,
//   - writes the change and its audit row (account_audit_log) in the same transaction.
// A role or restaurant change ends the account's sessions: the database trigger in 048_account_audit.sql does
// that, so it holds for every code path.
//
// The new admin roles are not created here. They come with invites (phase 3b); until then ADMIN_ROLES_ENABLED
// only lets an existing account be moved between roles that the actor may manage.
import type { PoolClient } from "pg";
import { query, withTransaction } from "@/lib/db";
import { hashPassword } from "@/lib/auth/session";
import { canManageRole, creatableRolesFor, isRole, ROLE_SCOPE, type Role } from "@/lib/auth/permissions";

export interface Actor {
  userId: string;
  role: string;
  /** The actor's own restaurant. Empty for a platform role. */
  businessId: string;
}

export type AccountOutcome<T extends object = Record<never, never>> = ({ ok: true } & T) | { ok: false; error: string };

export const NOT_FOUND = "Account not found";
export const NOT_ALLOWED = "You do not have permission to do this";
export const MIN_PASSWORD_LENGTH = 6;
const USERNAME_RULE = /^[a-z0-9_]{3,30}$/;
const USERNAME_MESSAGE = "Username must be 3–30 characters and contain only letters, numbers, or underscores";

/** A refusal thrown inside a transaction, so everything done so far rolls back. */
export class Refusal extends Error {}
export const refuse = (message: string): never => {
  throw new Refusal(message);
};

async function run<T extends object>(work: (client: PoolClient) => Promise<T>): Promise<AccountOutcome<T>> {
  try {
    return { ok: true, ...(await withTransaction(work)) };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, error: error.message };
    const code = (error as { code?: string }).code;
    if (code === "23505") return { ok: false, error: "This username is already taken. Please choose another." };
    if (code === "55P03") return { ok: false, error: "That account is being changed right now. Please try again." };
    console.error("[accounts] failed:", (error as Error).message);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

const usernameToEmail = (username: string) => `${username.toLowerCase()}@tzs.internal`;

interface Target {
  id: string;
  role: string;
  username: string | null;
  email: string;
  employer_business_id: string | null;
}

/**
 * The actor as the database has it right now, under a shared row lock held to the end of the transaction: a role or
 * restaurant that has moved on since the guard ran is refused, and one that changes while this runs waits for it.
 */
export async function recheckActor(client: PoolClient, actor: Actor): Promise<void> {
  const { rows } = await client.query<{ role: string; status: string; employer: string | null; owned: string | null }>(
    `SELECT p.role, p.status, p.employer_business_id AS employer,
            (SELECT b.id FROM business_information b WHERE b.user_id = p.id) AS owned
       FROM user_profiles p WHERE p.id = $1
        FOR SHARE OF p`,
    [actor.userId],
  );
  const now = rows[0];
  if (!now || now.status !== "approved" || now.role !== actor.role) refuse(NOT_ALLOWED);
  if (ROLE_SCOPE[actor.role as Role] === "platform") {
    if (actor.businessId !== "" || now.employer !== null) refuse(NOT_ALLOWED);
  } else if (!actor.businessId || (now.owned ?? now.employer) !== actor.businessId) {
    refuse(NOT_ALLOWED);
  }
}

/**
 * Locks and returns the target, but only if it is inside the actor's reach: same restaurant (or, for the super
 * admin, a platform admin), not the actor, and a role the actor may manage. Anything outside reach is "not found".
 */
async function lockTarget(client: PoolClient, actor: Actor, targetId: string): Promise<Target> {
  if (!isRole(actor.role)) refuse(NOT_ALLOWED);
  if (targetId === actor.userId) refuse("You cannot change your own account here");
  const { rows } = await client.query<Target>(
    `SELECT p.id, p.role, p.username, p.employer_business_id, u.email
       FROM user_profiles p JOIN users u ON u.id = p.id
      WHERE p.id = $1
        FOR UPDATE OF p`,
    [targetId],
  );
  const target = rows[0];
  if (!target) return refuse(NOT_FOUND);
  const platformActor = ROLE_SCOPE[actor.role as Role] === "platform";
  const inReach = platformActor ? target.employer_business_id === null : target.employer_business_id === actor.businessId;
  if (!inReach) return refuse(NOT_FOUND);
  if (!canManageRole(actor.role, target.role)) return refuse(NOT_ALLOWED);
  return target;
}

export async function audit(
  client: PoolClient,
  actor: Actor,
  entry: { action: string; target: { id: string; label: string | null }; fromRole?: string | null; toRole?: string | null; detail?: object },
): Promise<void> {
  await client.query(
    `INSERT INTO account_audit_log (actor_id, actor_role, action, target_id, target_label, business_id, from_role, to_role, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      actor.userId,
      actor.role,
      entry.action,
      entry.target.id,
      entry.target.label,
      actor.businessId || null,
      entry.fromRole ?? null,
      entry.toRole ?? null,
      JSON.stringify(entry.detail ?? {}),
    ],
  );
}

const label = (target: Target) => target.username ?? target.email;

// --- create -----------------------------------------------------------------------------------------------

/** A waiter, kitchen or bar account for the actor's restaurant, with a username and password. */
export async function createStaffAccount(
  actor: Actor,
  input: { username: string; password: string; role: string },
): Promise<AccountOutcome<{ id: string; username: string }>> {
  if (!isRole(actor.role) || ROLE_SCOPE[actor.role] !== "business" || !actor.businessId) return { ok: false, error: NOT_ALLOWED };
  const role = input.role;
  if (role !== "waiter" && role !== "kitchen" && role !== "bar") return { ok: false, error: "Choose a valid role for this account" };
  if (!canManageRole(actor.role, role)) return { ok: false, error: NOT_ALLOWED };
  if (!(creatableRolesFor(actor.role) as string[]).includes(role)) {
    return { ok: false, error: role === "bar" ? "Bar accounts are not available yet" : "Choose a valid role for this account" };
  }
  const username = input.username.toLowerCase().trim();
  if (!USERNAME_RULE.test(username)) return { ok: false, error: USERNAME_MESSAGE };
  if (input.password.length < MIN_PASSWORD_LENGTH) return { ok: false, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` };

  const passwordHash = await hashPassword(input.password); // slow: before the transaction opens
  return run(async (client) => {
    await recheckActor(client, actor);
    const taken = await client.query("SELECT 1 FROM user_profiles WHERE username = $1", [username]);
    if (taken.rowCount) refuse("This username is already taken. Please choose another.");
    const user = await client.query<{ id: string }>("INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id", [
      usernameToEmail(username),
      passwordHash,
    ]);
    const id = user.rows[0].id;
    await client.query(
      `INSERT INTO user_profiles (id, business_name, phone_number, username, role, status, first_login, employer_business_id)
       VALUES ($1, $2, '', $2, $3, 'approved', false, $4)`,
      [id, username, role, actor.businessId],
    );
    await audit(client, actor, { action: "create", target: { id, label: username }, toRole: role });
    return { id, username };
  });
}

// --- change -----------------------------------------------------------------------------------------------

const STAFF_ROLES: readonly string[] = ["waiter", "kitchen", "bar"];

/**
 * Moves a staff account between the staff roles (waiter, kitchen, bar). Ends that account's sessions. It does NOT make or
 * unmake an admin: those accounts come only from an invitation (and Google), so promoting staff here would skip both.
 */
export async function changeAccountRole(actor: Actor, targetId: string, newRole: string): Promise<AccountOutcome<{ role: string }>> {
  return run(async (client) => {
    await recheckActor(client, actor);
    const target = await lockTarget(client, actor, targetId);
    if (!isRole(newRole)) return refuse("Choose a valid role for this account");
    if (newRole === target.role) return refuse("That is already this account's role");
    if (!STAFF_ROLES.includes(target.role) || !STAFF_ROLES.includes(newRole)) return refuse("Only staff can move between staff roles here");
    if (!canManageRole(actor.role, newRole)) return refuse(NOT_ALLOWED);

    await client.query("UPDATE user_profiles SET role = $2, updated_at = now() WHERE id = $1", [target.id, newRole]);
    await audit(client, actor, { action: "role_change", target: { id: target.id, label: label(target) }, fromRole: target.role, toRole: newRole });
    return { role: newRole };
  });
}

/** Removes an account and everything that signs it in. The audit row is kept. */
/**
 * Removes an account. One that has history (it took a payment, wrote off a bill, reviewed a signup) cannot be deleted
 * without breaking those records, so it is DISABLED instead: it can no longer sign in by any route (its sessions, its
 * password and its Google link are gone, and its status is `rejected`, which every sign-in check already refuses),
 * its sign-in name is freed, and the records keep pointing at it. `kept: true` says which of the two happened.
 */
export async function removeAccount(actor: Actor, targetId: string, expectRole?: Role): Promise<AccountOutcome<{ kept: boolean }>> {
  return run(async (client) => {
    await recheckActor(client, actor);
    const target = await lockTarget(client, actor, targetId);
    // A screen for one kind of account (the admins) must not remove another kind through it.
    if (expectRole && target.role !== expectRole) return refuse(NOT_FOUND);
    await client.query("DELETE FROM sessions WHERE user_id = $1", [target.id]);
    let kept = false;
    await client.query("SAVEPOINT remove_account");
    try {
      await client.query("DELETE FROM user_profiles WHERE id = $1", [target.id]);
      await client.query("DELETE FROM users WHERE id = $1", [target.id]);
    } catch (error) {
      if ((error as { code?: string }).code !== "23503") throw error;
      await client.query("ROLLBACK TO SAVEPOINT remove_account");
      kept = true;
      const tag = target.id.replace(/-/g, "").slice(0, 12);
      await client.query("DELETE FROM user_identities WHERE user_id = $1", [target.id]);
      await client.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [target.id]);
      await client.query("UPDATE users SET password_hash = NULL, email = $2 WHERE id = $1", [target.id, `removed_${tag}@tzs.internal`]);
      await client.query(
        "UPDATE user_profiles SET status = 'rejected', username = CASE WHEN username IS NULL THEN NULL ELSE $2 END, business_name = $2, updated_at = now() WHERE id = $1",
        [target.id, `removed_${tag}`],
      );
    }
    await audit(client, actor, {
      action: "remove",
      target: { id: target.id, label: label(target) },
      fromRole: target.role,
      ...(kept ? { detail: { kept: true } } : {}),
    });
    return { kept };
  });
}

/** Sets a new password and signs the account out everywhere. */
export async function resetAccountPassword(actor: Actor, targetId: string, newPassword: string): Promise<AccountOutcome> {
  if (newPassword.length < MIN_PASSWORD_LENGTH) return { ok: false, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` };
  const passwordHash = await hashPassword(newPassword);
  return run(async (client) => {
    await recheckActor(client, actor);
    const target = await lockTarget(client, actor, targetId);
    // Only staff sign in with a password the owner manages. An admin's or owner's sign-in is Google; setting a password
    // on such an account would add a way in that nobody asked for.
    if (target.role !== "waiter" && target.role !== "kitchen" && target.role !== "bar") return refuse(NOT_ALLOWED);
    await client.query("UPDATE users SET password_hash = $2 WHERE id = $1", [target.id, passwordHash]);
    await client.query("DELETE FROM sessions WHERE user_id = $1", [target.id]);
    await audit(client, actor, { action: "password_reset", target: { id: target.id, label: label(target) } });
    return {};
  });
}

/** Changes a staff member's username, which is also their sign-in name. Ends their sessions. */
export async function renameStaffAccount(actor: Actor, targetId: string, newUsername: string): Promise<AccountOutcome<{ username: string }>> {
  const username = newUsername.toLowerCase().trim();
  if (!USERNAME_RULE.test(username)) return { ok: false, error: USERNAME_MESSAGE };
  return run(async (client) => {
    await recheckActor(client, actor);
    const target = await lockTarget(client, actor, targetId);
    if (target.role !== "waiter" && target.role !== "kitchen" && target.role !== "bar") return refuse(NOT_ALLOWED); // only staff sign in by username
    const taken = await client.query("SELECT 1 FROM user_profiles WHERE username = $1 AND id <> $2", [username, target.id]);
    if (taken.rowCount) refuse("Username already taken");
    await client.query("UPDATE users SET email = $2 WHERE id = $1", [target.id, usernameToEmail(username)]);
    await client.query("UPDATE user_profiles SET username = $2, business_name = $2, updated_at = now() WHERE id = $1", [target.id, username]);
    await client.query("DELETE FROM sessions WHERE user_id = $1", [target.id]);
    await audit(client, actor, {
      action: "username_change",
      target: { id: target.id, label: username },
      fromRole: target.role,
      detail: { from: target.username, to: username },
    });
    return { username };
  });
}

// --- reading ----------------------------------------------------------------------------------------------

export interface StaffRow {
  id: string;
  username: string;
  role: "waiter" | "kitchen" | "bar";
  status: string;
  employer_business_id: string;
  first_login: boolean;
  created_at: string;
  updated_at: string;
}

/** The waiter, kitchen and bar accounts of one restaurant, newest first. */
export async function listStaff(businessId: string): Promise<StaffRow[]> {
  if (!businessId) return [];
  return query<StaffRow>(
    `SELECT id, username, role, status, employer_business_id, first_login, created_at, updated_at
       FROM user_profiles
      WHERE employer_business_id = $1 AND role IN ('waiter','kitchen','bar') AND status <> 'rejected'
      ORDER BY created_at DESC`,
    [businessId],
  );
}

export interface AuditRow {
  id: string;
  at: string;
  actor_role: string | null;
  action: string;
  target_label: string | null;
  from_role: string | null;
  to_role: string | null;
}

/**
 * Recent account changes. A restaurant sees only its own; the platform (empty `businessId`) sees every
 * restaurant's and its own. Never includes the actor's id or the detail column: names and roles are enough to read.
 */
export async function listAccountHistory(businessId: string, limit = 50): Promise<AuditRow[]> {
  const capped = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200);
  const columns = "id, at, actor_role, action, target_label, from_role, to_role";
  return businessId
    ? query<AuditRow>(`SELECT ${columns} FROM account_audit_log WHERE business_id = $1 ORDER BY at DESC, id LIMIT $2`, [businessId, capped])
    : query<AuditRow>(`SELECT ${columns} FROM account_audit_log ORDER BY at DESC, id LIMIT $1`, [capped]);
}

export interface PlatformAuditRow extends AuditRow {
  /** The restaurant the change belongs to; null for a platform-level change (platform admins, recoveries of platform users). */
  restaurant: string | null;
}

export const AUDIT_PAGE_SIZE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The platform's view of account changes, newest first, a page at a time. `scope` is "all", "platform" (changes that
 * belong to no restaurant) or one restaurant's business id. A scope that is none of these is treated as "all", never
 * passed to the database. Like listAccountHistory it never returns the actor's id or the detail column.
 */
export async function listPlatformAccountHistory(input: { page?: number; scope?: string } = {}): Promise<{ entries: PlatformAuditRow[]; page: number; hasMore: boolean }> {
  const page = Math.min(Math.max(Math.trunc(input.page ?? 1) || 1, 1), 1000);
  const scope = input.scope === "platform" ? "platform" : input.scope && UUID.test(input.scope) ? input.scope.toLowerCase() : "all";
  const rows = await query<PlatformAuditRow>(
    `SELECT a.id, a.at, a.actor_role, a.action, a.target_label, a.from_role, a.to_role, p.business_name AS restaurant
       FROM account_audit_log a
       LEFT JOIN business_information b ON b.id = a.business_id
       LEFT JOIN user_profiles p ON p.id = b.user_id
      WHERE ($1 = 'all' OR ($1 = 'platform' AND a.business_id IS NULL) OR a.business_id::text = $1)
      ORDER BY a.at DESC, a.id
      LIMIT $2 OFFSET $3`,
    [scope, AUDIT_PAGE_SIZE + 1, (page - 1) * AUDIT_PAGE_SIZE],
  );
  return { entries: rows.slice(0, AUDIT_PAGE_SIZE), page, hasMore: rows.length > AUDIT_PAGE_SIZE };
}

/** The restaurants that have any account history, for the filter. */
export async function listAuditedRestaurants(): Promise<{ id: string; name: string }[]> {
  return query<{ id: string; name: string }>(
    `SELECT b.id, p.business_name AS name
       FROM business_information b JOIN user_profiles p ON p.id = b.user_id
      WHERE EXISTS (SELECT 1 FROM account_audit_log a WHERE a.business_id = b.id)
      ORDER BY lower(p.business_name)`,
  );
}

export interface AdminRow {
  id: string;
  email: string;
  status: string;
  created_at: string;
}

/**
 * The admin accounts the actor manages: a restaurant's restaurant admins, or, from the platform, the platform admins.
 * Never another restaurant's.
 */
export async function listAdmins(actor: Actor, role: "restaurant-admin" | "platform-admin"): Promise<AdminRow[]> {
  if (!isRole(actor.role) || !canManageRole(actor.role, role)) return [];
  if (role === "restaurant-admin") {
    if (!actor.businessId) return [];
    return query<AdminRow>(
      `SELECT p.id, u.email, p.status, p.created_at FROM user_profiles p JOIN users u ON u.id = p.id
        WHERE p.role = 'restaurant-admin' AND p.employer_business_id = $1 AND p.status <> 'rejected' ORDER BY p.created_at DESC`,
      [actor.businessId],
    );
  }
  return query<AdminRow>(
    `SELECT p.id, u.email, p.status, p.created_at FROM user_profiles p JOIN users u ON u.id = p.id
      WHERE p.role = 'platform-admin' AND p.employer_business_id IS NULL AND p.status <> 'rejected' ORDER BY p.created_at DESC`,
  );
}
