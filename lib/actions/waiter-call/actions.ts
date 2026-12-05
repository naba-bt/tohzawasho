// lib/actions/waiter-call/actions.ts
"use server";

// "Call a waiter" for staff (plan "staff notifications", 5.4): answering a table's call, and the switch for the feature. The
// rules are in lib/sessions/waiter-call.ts; these only check who is asking. The business is always the signed-in
// user's, never the request's.

import { revalidatePath } from "next/cache";
import { pool } from "@/lib/db";
import { requirePermission } from "@/lib/auth/roles";
import { invalidateAvailability } from "@/lib/menu/availability";
import { answerCall, waiterCallEnabled, type StaffAnswer } from "@/lib/sessions/waiter-call";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Result<T = object> = ({ success: true } & T) | { success: false; error: string };

/**
 * "On my way" or "Done" on a table's call. The owner, an admin or a waiter (waiter-call:answer). The first "On my way" wins; a second is told who is already
 * going (`by`, null when it is the person asking).
 */
export async function answerWaiterCall(input: { callId: string; answer: StaffAnswer }): Promise<Result<{ state: "on_the_way" | "done"; by: string | null }>> {
  try {
    const access = await requirePermission("waiter-call:answer");
    if (!access.ok) return { success: false, error: access.error };
    if (!UUID.test(String(input?.callId)) || (input.answer !== "on_my_way" && input.answer !== "done")) {
      return { success: false, error: "That call is not valid." };
    }
    const result = await answerCall({ businessId: access.businessId, userId: access.userId, callId: input.callId, answer: input.answer });
    if (!result.ok) return { success: false, error: result.reason === "closed" ? "That call has already ended." : "That call was not found." };
    return { success: true, state: result.state, by: result.by };
  } catch (error) {
    console.error("Error answering a call:", error);
    return { success: false, error: "Failed to answer the call" };
  }
}

/** Whether guests can call a waiter from their phones. settings:manage. */
export async function getWaiterCallSetting(): Promise<Result<{ enabled: boolean }>> {
  try {
    const access = await requirePermission("settings:manage");
    if (!access.ok) return { success: false, error: access.error };
    return { success: true, enabled: await waiterCallEnabled(pool, access.businessId) };
  } catch (error) {
    console.error("Error reading the call setting:", error);
    return { success: false, error: "Failed to load the setting" };
  }
}

/**
 * The owner's switch. Turning it off ends every open call (a trigger, 038). Open menus learn it within seconds through
 * the availability poll, whose cache is dropped here. settings:manage.
 */
export async function setWaiterCallEnabled(enabled: boolean): Promise<Result<{ enabled: boolean }>> {
  try {
    const access = await requirePermission("settings:manage");
    if (!access.ok) return { success: false, error: access.error };
    if (typeof enabled !== "boolean") return { success: false, error: "Choose on or off" };
    await pool.query(
      `INSERT INTO public.business_settings (business_id, waiter_call_enabled) VALUES ($1, $2)
       ON CONFLICT (business_id) DO UPDATE SET waiter_call_enabled = $2, updated_at = now()`,
      [access.businessId, enabled],
    );
    invalidateAvailability(access.businessId);
    revalidatePath("/owner-dashboard/settings");
    return { success: true, enabled };
  } catch (error) {
    console.error("Error saving the call setting:", error);
    return { success: false, error: "Failed to save the setting" };
  }
}
