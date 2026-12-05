// lib/actions/push/actions.ts
"use server";

import * as z from "zod";
import { requirePermission } from "@/lib/auth/roles";
import { vapidConfig } from "@/lib/push/config";
import { hasSubscription, removeSubscription, saveSubscription, sendTestPush } from "@/lib/push/service";

// Push notifications for the staff screens (plan 10, phase 8b). The owner's devices (and a restaurant admin's) hear everything; a kitchen
// or bar login hears its own station; a waiter hears calls from the tables (038).
// Every call re-checks who is asking, and the subscription is always saved for the person asking.
type PushRole = "restaurant-owner" | "restaurant-admin" | "waiter" | "kitchen" | "bar";
const stationOf = (role: string): "kitchen" | "bar" | null => (role === "kitchen" || role === "bar" ? role : null);

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({ p256dh: z.string().min(10).max(256), auth: z.string().min(10).max(256) }),
});

type Result<T = object> = ({ success: true } & T) | { success: false; error: string };

/** Whether push is set up on this server, and the public key a browser needs to subscribe. */
export async function getPushConfig(): Promise<Result<{ enabled: boolean; publicKey: string | null }>> {
  const access = await requirePermission("push:receive");
  if (!access.ok) return { success: false, error: access.error };
  const config = vapidConfig();
  return { success: true, enabled: config !== null, publicKey: config?.publicKey ?? null };
}

/** Is this browser (by its endpoint) already subscribed for the person asking? */
export async function isPushSubscribed(endpoint: string): Promise<Result<{ subscribed: boolean }>> {
  const access = await requirePermission("push:receive");
  if (!access.ok) return { success: false, error: access.error };
  return { success: true, subscribed: await hasSubscription(access.userId, endpoint) };
}

export async function savePushSubscription(input: unknown): Promise<Result> {
  try {
    const access = await requirePermission("push:receive");
    if (!access.ok) return { success: false, error: access.error };
    if (!vapidConfig()) return { success: false, error: "Notifications are not set up on this server" };
    const parsed = subscriptionSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: "This browser sent a notification address we cannot use" };
    const saved = await saveSubscription({
      userId: access.userId,
      businessId: access.businessId,
      station: stationOf(access.role),
      role: access.role as PushRole,
      subscription: parsed.data,
    });
    return saved.ok ? { success: true } : { success: false, error: saved.error };
  } catch (error) {
    console.error("Error saving a push subscription:", error);
    return { success: false, error: "Failed to turn notifications on" };
  }
}

export async function removePushSubscription(endpoint: string): Promise<Result> {
  try {
    const access = await requirePermission("push:receive");
    if (!access.ok) return { success: false, error: access.error };
    await removeSubscription(access.userId, String(endpoint).slice(0, 2048));
    return { success: true };
  } catch (error) {
    console.error("Error removing a push subscription:", error);
    return { success: false, error: "Failed to turn notifications off" };
  }
}

/** "Send me a test": reaches this person's own devices at once, so they can see it works. */
export async function sendPushTest(): Promise<Result<{ sent: number }>> {
  try {
    const access = await requirePermission("push:receive");
    if (!access.ok) return { success: false, error: access.error };
    if (!vapidConfig()) return { success: false, error: "Notifications are not set up on this server" };
    const outcome = await sendTestPush(access.userId);
    if (outcome.sent === 0) {
      return { success: false, error: "No notification reached this phone. Turn notifications off and on again." };
    }
    return { success: true, sent: outcome.sent };
  } catch (error) {
    console.error("Error sending a test notification:", error);
    return { success: false, error: "Failed to send the test" };
  }
}
