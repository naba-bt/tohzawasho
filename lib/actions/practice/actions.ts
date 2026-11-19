// lib/actions/practice/actions.ts
"use server";

import { revalidatePath } from "next/cache";
import { OWNER_ONLY, requireRole } from "@/lib/auth/roles";
import { endPractice, readPractice, startPractice, type PracticeState } from "@/lib/practice/service";
import type { Station } from "@/lib/orders/service";

// The practice table (plan 9.6): owner only. Every rule that keeps it out of bills and reports is in the
// database (migration 028); these only start it, show it and end it.

export async function getPractice(): Promise<{ success: true; practice: PracticeState } | { success: false; error: string }> {
  try {
    const access = await requireRole(OWNER_ONLY);
    if (!access.ok) return { success: false, error: access.error };
    return { success: true, practice: await readPractice(access.businessId) };
  } catch (error) {
    console.error("Error reading the practice order:", error);
    return { success: false, error: "Failed to load the practice order" };
  }
}

export async function tryPractice(): Promise<
  { success: true; stations: Station[] } | { success: false; error: string }
> {
  try {
    const access = await requireRole(OWNER_ONLY);
    if (!access.ok) return { success: false, error: access.error };
    const result = await startPractice({ businessId: access.businessId, userId: access.userId });
    if (!result.ok) return { success: false, error: result.error };
    revalidatePath("/owner-dashboard/order");
    return { success: true, stations: result.stations };
  } catch (error) {
    console.error("Error starting the practice order:", error);
    return { success: false, error: "Failed to start the practice order" };
  }
}

export async function stopPractice(): Promise<{ success: true } | { success: false; error: string }> {
  try {
    const access = await requireRole(OWNER_ONLY);
    if (!access.ok) return { success: false, error: access.error };
    await endPractice(access.businessId);
    revalidatePath("/owner-dashboard/order");
    return { success: true };
  } catch (error) {
    console.error("Error ending the practice order:", error);
    return { success: false, error: "Failed to end the practice order" };
  }
}
