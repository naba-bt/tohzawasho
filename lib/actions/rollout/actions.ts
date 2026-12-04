// lib/actions/rollout/actions.ts
"use server";

import { requirePermission } from "@/lib/auth/roles";
import { getRollout, type Rollout } from "@/lib/auth/google/rollout";

/** How far the move to Google has got. Only the super admin. */
export async function getSignInRollout(): Promise<{ success: true; rollout: Rollout } | { success: false; error: string }> {
  const guard = await requirePermission("platform:signin-rollout.view");
  if (!guard.ok) return { success: false, error: guard.error };
  try {
    return { success: true, rollout: await getRollout() };
  } catch (error) {
    console.error("Error reading the sign-in rollout:", error);
    return { success: false, error: "Failed to load the sign-in methods" };
  }
}
