// lib/actions/employee/actions.ts
"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getSessionUser } from "@/lib/auth/session";
import { requirePermission } from "@/lib/auth/roles";
import { confirmSensitive } from "@/lib/auth/reauth";
import {
  createStaffAccount,
  listAccountHistory,
  listStaff,
  removeAccount,
  renameStaffAccount,
  resetAccountPassword,
  type Actor,
  type AuditRow,
} from "@/lib/auth/accounts";
import type { CreateWaiterDTO, Waiter, WaiterResponse } from "@/lib/types/employee";

// Managing the staff accounts of a restaurant. Who may do it is the `staff:manage` permission (the owner and a
// restaurant admin); who may touch which account is decided in lib/auth/accounts.ts, which also keeps the audit
// trail. These actions only authenticate the caller, confirm the password where it is asked for, and translate.

const EMPLOYEE_PAGE = "/owner-dashboard/employee";

async function staffActor(): Promise<{ ok: true; actor: Actor } | { ok: false; error: string }> {
  const guard = await requirePermission("staff:manage");
  if (!guard.ok) return guard;
  return { ok: true, actor: { userId: guard.userId, role: guard.role, businessId: guard.businessId } };
}

/** The caller's own password, asked again for changes to someone else's login. */
async function confirmCallerPassword(password: string): Promise<{ ok: true } | { ok: false; error: string; needsGoogle?: boolean }> {
  const user = await getSessionUser();
  if (!user) return { ok: false, error: "Not authenticated" };
  return confirmSensitive(user, password, await headers()); // a password, or a recent "confirm with Google"
}

// Fetch all staff (waiter, kitchen, bar) for the current restaurant
export async function getWaiters(): Promise<WaiterResponse> {
  try {
    const who = await staffActor();
    if (!who.ok) return { success: false, error: who.error };
    const rows = await listStaff(who.actor.businessId);
    const waiters: Waiter[] = rows.map((p) => ({
      id: p.id,
      username: p.username ?? "",
      role: p.role,
      status: p.status as Waiter["status"],
      employer_business_id: p.employer_business_id,
      first_login: p.first_login,
      created_at: p.created_at,
      updated_at: p.updated_at,
    }));
    return { success: true, waiters };
  } catch (error) {
    console.error("Error fetching staff:", error);
    return { success: false, error: "Failed to fetch employees" };
  }
}

// Create a new staff account (waiter or kitchen; bar once BAR_ROLE_ENABLED is on)
export async function createWaiter(data: CreateWaiterDTO): Promise<WaiterResponse> {
  const who = await staffActor();
  if (!who.ok) return { success: false, error: who.error };

  const created = await createStaffAccount(who.actor, { username: data.username, password: data.password, role: data.role });
  if (!created.ok) return { success: false, error: created.error };

  revalidatePath(EMPLOYEE_PAGE);
  const now = new Date().toISOString();
  return {
    success: true,
    waiter: {
      id: created.id,
      username: created.username,
      role: data.role,
      status: "approved",
      employer_business_id: who.actor.businessId,
      first_login: false,
      created_at: now,
      updated_at: now,
    },
  };
}

// Delete a staff member
export async function deleteWaiter(waiterId: string): Promise<{ success: boolean; error?: string }> {
  const who = await staffActor();
  if (!who.ok) return { success: false, error: who.error };

  const removed = await removeAccount(who.actor, waiterId);
  if (!removed.ok) return { success: false, error: removed.error };

  revalidatePath(EMPLOYEE_PAGE);
  return { success: true };
}

// Update a staff member's username (the caller must confirm their own password)
export async function updateWaiterUsername(
  waiterId: string,
  newUsername: string,
  ownerPassword: string,
): Promise<{ success: boolean; error?: string; needsGoogle?: boolean }> {
  const who = await staffActor();
  if (!who.ok) return { success: false, error: who.error };
  const confirmed = await confirmCallerPassword(ownerPassword);
  if (!confirmed.ok) return { success: false, error: confirmed.error, needsGoogle: confirmed.needsGoogle };

  const renamed = await renameStaffAccount(who.actor, waiterId, newUsername);
  if (!renamed.ok) return { success: false, error: renamed.error };

  revalidatePath(EMPLOYEE_PAGE);
  return { success: true };
}

// Reset a staff member's password (the caller must confirm their own password)
export async function updateWaiterPassword(
  waiterId: string,
  newPassword: string,
  ownerPassword: string,
): Promise<{ success: boolean; error?: string; needsGoogle?: boolean }> {
  const who = await staffActor();
  if (!who.ok) return { success: false, error: who.error };
  const confirmed = await confirmCallerPassword(ownerPassword);
  if (!confirmed.ok) return { success: false, error: confirmed.error, needsGoogle: confirmed.needsGoogle };

  const reset = await resetAccountPassword(who.actor, waiterId, newPassword);
  if (!reset.ok) return { success: false, error: reset.error };
  return { success: true };
}

// Recent changes to accounts: who created, renamed, reset or removed whom. Owners see their restaurant's.
export async function getAccountHistory(): Promise<{ success: boolean; entries?: AuditRow[]; error?: string }> {
  const guard = await requirePermission("account-audit:view");
  if (!guard.ok) return { success: false, error: guard.error };
  try {
    return { success: true, entries: await listAccountHistory(guard.businessId) };
  } catch (error) {
    console.error("Error reading the account history:", error);
    return { success: false, error: "Failed to load the history" };
  }
}
