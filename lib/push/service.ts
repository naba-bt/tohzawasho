// Sending push notifications and keeping the subscriptions (plan 10, 14.4, 14.8; migration 029).
//
// PUSH IS BEST EFFORT, and the screens' own bell and repeating alarm stay the primary channel (plan 10). So this
// never promises exactly once: a row of the outbox is sent to every subscribed device, and only when nobody at
// all received it (every send failed in a way that may pass) is the row retried, which can show a device the
// same notification twice; the notification's tag makes the second one replace the first, not stack.
//
// Called by the outbox worker with no transaction open and no connection held (plan 14.8): the sends wait on
// the network, 8 seconds at most each, in parallel.

import webpush from "web-push";
import { pool } from "@/lib/db";
import { isDelegationEnabled } from "@/lib/auth/permissions";
import type { OutboxRow } from "@/lib/jobs/outbox";
import { readPlanAccess } from "@/lib/plans/subscription";
import { vapidConfig, type VapidConfig } from "./config";
import { isKnownPushEndpoint } from "./endpoint";
import { messageFor, TEST_MESSAGE, type MessageContext, type PushMessage } from "./message";

export type PushTarget = { endpoint: string; keys: { p256dh: string; auth: string } };
export type PushOptions = { ttlSeconds: number; urgency: "high" | "normal" };
/** The one call that reaches a push service. Replaceable, so a test never leaves the machine. */
export type PushClient = (target: PushTarget, payload: string, options: PushOptions, vapid: VapidConfig) => Promise<void>;

export const realPushClient: PushClient = async (target, payload, options, vapid) => {
  await webpush.sendNotification(target, payload, {
    TTL: options.ttlSeconds,
    urgency: options.urgency,
    timeout: 8_000,
    vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
  });
};

export type PushDeps = { client?: PushClient; config?: VapidConfig | null };
export type PushOutcome = { sent: number; removed: number; failed: number };

type SubscriptionRow = { id: string; endpoint: string; p256dh: string; auth: string };

// A push service answers 404 or 410 when the subscription is gone for good (the phone uninstalled the app or the
// owner turned notifications off in the browser): that row is deleted. Anything else may pass.
const isGone = (error: unknown) => {
  const status = (error as { statusCode?: number }).statusCode;
  return status === 404 || status === 410;
};

async function sendToMany(rows: SubscriptionRow[], message: PushMessage, options: PushOptions, deps: PushDeps): Promise<PushOutcome> {
  const config = deps.config === undefined ? vapidConfig() : deps.config;
  if (!config || rows.length === 0) return { sent: 0, removed: 0, failed: 0 };
  const client = deps.client ?? realPushClient;
  const payload = JSON.stringify(message);

  const results = await Promise.all(
    rows.map(async (row): Promise<"sent" | "gone" | "failed"> => {
      // An address saved before the allowlist, or edited in the database: never send to it.
      if (!isKnownPushEndpoint(row.endpoint)) return "gone";
      try {
        await client({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, payload, options, config);
        return "sent";
      } catch (error) {
        if (isGone(error)) return "gone";
        console.error(`[push] send to subscription ${row.id} failed:`, (error as Error).message);
        return "failed";
      }
    }),
  );

  const sentIds = rows.filter((_, i) => results[i] === "sent").map((r) => r.id);
  const goneIds = rows.filter((_, i) => results[i] === "gone").map((r) => r.id);
  if (sentIds.length) await pool.query(`UPDATE public.push_subscriptions SET last_success_at = now() WHERE id = ANY($1::uuid[])`, [sentIds]);
  if (goneIds.length) await pool.query(`DELETE FROM public.push_subscriptions WHERE id = ANY($1::uuid[])`, [goneIds]);
  return { sent: sentIds.length, removed: goneIds.length, failed: results.filter((r) => r === "failed").length };
}

// Who a row is for, decided when it is sent:
// - new_lines: the station's devices, and the owner's only when guests sent the order. An order the owner or a
//   waiter typed in is not pushed to the owner's phone: they placed it (plan "staff notifications", D5). A row
//   whose submission cannot be read is pushed to the owner too, as before.
// - request: the owner's devices (037), and the waiters' when the owner has let waiters answer requests (phase 1b).
// - waiter_call: the owner's devices and the waiters' (038).
// The owner's devices are those with no station whose role is the owner's (null on rows saved before 037).
type Audience = { owner: boolean; waiters?: boolean; station: "kitchen" | "bar" | null };
const PUSHED_KINDS = new Set(["new_lines", "request", "waiter_call"]);

async function waitersMayAnswerRequests(businessId: string): Promise<boolean> {
  if (!isDelegationEnabled()) return false;
  const { rows } = await pool.query(
    `SELECT 1 FROM public.business_role_permissions WHERE business_id = $1 AND role = 'waiter' AND permission = 'session:answer'`,
    [businessId],
  );
  return rows.length > 0;
}

async function audienceAndContext(row: OutboxRow): Promise<{ audience: Audience; context: MessageContext }> {
  if (row.kind === "request" || row.kind === "waiter_call") {
    const table = await pool.query<{ table_number: string }>(
      `SELECT table_number FROM public.restaurant_tables WHERE id = $1 AND business_id = $2`,
      [row.payload.table_id ?? null, row.business_id],
    );
    // A waiter the owner has allowed to answer guests' requests (session:answer, plan phase 1b) hears them too.
    const waitersAnswer = row.kind === "request" && (await waitersMayAnswerRequests(row.business_id));
    return {
      audience: { owner: true, waiters: row.kind === "waiter_call" || waitersAnswer, station: null },
      context: { tableNumber: table.rows[0]?.table_number ?? null },
    };
  }
  if (row.kind === "new_lines" && typeof row.payload.submission_id === "string") {
    const submission = await pool.query<{ source: string }>(
      `SELECT source FROM public.order_submissions WHERE id = $1 AND business_id = $2`,
      [row.payload.submission_id, row.business_id],
    );
    const source = submission.rows[0]?.source;
    return { audience: { owner: source !== "staff", station: row.station }, context: {} };
  }
  return { audience: { owner: true, station: row.station }, context: {} };
}

/**
 * Pushes one outbox row to the devices that should hear it (see Audience). Throws only when it should be tried
 * again, that is when nobody received it and at least one send failed in a way that may pass.
 */
export async function pushOutboxRow(row: OutboxRow, deps: PushDeps = {}): Promise<PushOutcome> {
  // A kind with no words (batch_ready, bill) is for the screens only: no lookups, no push.
  if (!PUSHED_KINDS.has(row.kind)) return { sent: 0, removed: 0, failed: 0 };
  // Notifications on the phone are part of Premium. Nothing is sent and nothing is tried again: the row is done. The
  // subscriptions stay, so the same devices hear it again after an upgrade.
  if ((await readPlanAccess(row.business_id)).plan !== "premium") return { sent: 0, removed: 0, failed: 0 };
  const { audience, context } = await audienceAndContext(row);
  const message = messageFor(row, context);
  if (!message) return { sent: 0, removed: 0, failed: 0 };
  const { rows } = await pool.query<SubscriptionRow>(
    `SELECT id, endpoint, p256dh, auth FROM public.push_subscriptions
      WHERE business_id = $1
        AND (($2::boolean AND station IS NULL AND coalesce(role, 'restaurant-owner') IN ('restaurant-owner', 'restaurant-admin'))
          OR ($4::boolean AND station IS NULL AND role = 'waiter')
          OR ($3::text IS NOT NULL AND station = $3::text))`,
    [row.business_id, audience.owner, audience.station, audience.waiters === true],
  );
  const outcome = await sendToMany(rows, message, { ttlSeconds: 60 * 60, urgency: "high" }, deps);
  if (outcome.sent === 0 && outcome.failed > 0) throw new Error(`push to ${outcome.failed} device(s) failed`);
  return outcome;
}

/** "Send me a test": to this person's own devices only, at once, outside the outbox. */
export async function sendTestPush(userId: string, deps: PushDeps = {}): Promise<PushOutcome> {
  const { rows } = await pool.query<SubscriptionRow>(
    `SELECT id, endpoint, p256dh, auth FROM public.push_subscriptions WHERE user_id = $1`,
    [userId],
  );
  return sendToMany(rows, TEST_MESSAGE, { ttlSeconds: 60, urgency: "normal" }, deps);
}

// ---------------------------------------------------------------------------------------------------------
// Subscriptions
// ---------------------------------------------------------------------------------------------------------

/** A person has a handful of devices. Past this the oldest subscription goes, so the table cannot be filled. */
export const MAX_SUBSCRIPTIONS_PER_USER = 5;

export async function saveSubscription(input: {
  userId: string;
  businessId: string;
  station: "kitchen" | "bar" | null;
  /** Who the device belongs to (037). Optional only for callers written before it. */
  role?: "restaurant-owner" | "restaurant-admin" | "waiter" | "kitchen" | "bar";
  subscription: PushTarget;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { endpoint, keys } = input.subscription;
  if (!isKnownPushEndpoint(endpoint)) return { ok: false, error: "This browser's notification service is not supported" };
  // The same browser signing in as someone else moves the subscription to them: one endpoint, one owner.
  await pool.query(
    `INSERT INTO public.push_subscriptions (user_id, business_id, endpoint, p256dh, auth, station, role)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (endpoint) DO UPDATE
       SET user_id = EXCLUDED.user_id, business_id = EXCLUDED.business_id, p256dh = EXCLUDED.p256dh,
           auth = EXCLUDED.auth, station = EXCLUDED.station, role = EXCLUDED.role, created_at = now(), last_success_at = NULL`,
    [input.userId, input.businessId, endpoint, keys.p256dh, keys.auth, input.station, input.role ?? null],
  );
  await pool.query(
    `DELETE FROM public.push_subscriptions
      WHERE user_id = $1 AND id NOT IN (
        SELECT id FROM public.push_subscriptions WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT $2)`,
    [input.userId, MAX_SUBSCRIPTIONS_PER_USER],
  );
  return { ok: true };
}

export async function removeSubscription(userId: string, endpoint: string): Promise<void> {
  await pool.query(`DELETE FROM public.push_subscriptions WHERE user_id = $1 AND endpoint = $2`, [userId, endpoint]);
}

export async function hasSubscription(userId: string, endpoint: string): Promise<boolean> {
  const { rows } = await pool.query(`SELECT 1 FROM public.push_subscriptions WHERE user_id = $1 AND endpoint = $2`, [userId, endpoint]);
  return rows.length > 0;
}
