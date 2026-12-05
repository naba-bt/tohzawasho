// lib/actions/session/actions.ts
"use server";

// The owner's side of customer ordering (plan 14.5, last paragraph): see what the tables are asking and
// answer it. Every action resolves the caller itself and fails closed; only the owner or an admin answers (a waiter
// places orders as before and never sees a customer's request). The rules live in lib/sessions/*: these
// are thin, validate what the screen sent, run one service call, drop the caches the change touches
// and return `{ success, data?, error? }` like the other actions. A refusal carries its `reason` code and
// any numbers the screen needs to ask again (a new total, the dishes that sold out).

import { revalidatePath, revalidateTag } from "next/cache";
import { pool } from "@/lib/db";
import { requirePermission } from "@/lib/auth/roles";
import { auditContextFrom, type AuditContext } from "@/lib/audit/context";
import { EntitlementLost, type Entitlement } from "@/lib/auth/entitlement";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import { listFirstOrderCards, decideFirstOrder, type FirstOrderCard } from "@/lib/sessions/first-order";
import { decideLargeOrder, listLargeOrderCards, type LargeOrderCard } from "@/lib/sessions/rounds";
import { decideResume, listResumeCards, type ResumeCard } from "@/lib/sessions/resume";
import {
  closeTableSession,
  decideJoinRequest,
  listOwnerRequests,
  readBlockedTables,
  readOwnerPeople,
  readStaffSessions,
  removeMember,
  unblockTablePhones,
  type BlockedTable,
  type OwnerPeople,
  type OwnerRequestCard,
  type StaffSession,
} from "@/lib/sessions/service";
import { cancelGroupOrder, nobodyAtTable, writeOffTab } from "@/lib/sessions/tab";
import { seatNextGroup as seatGroup, type DishNotServed } from "@/lib/sessions/next-group";
import { cleanWriteOffNote, money, WRITE_OFF_NOTE_MAX, WRITE_OFF_NOTE_MIN } from "@/lib/utils/write-off";

export type SessionActionResult<T = object> =
  | { success: true; data: T }
  | { success: false; error: string; reason?: string; details?: Record<string, unknown> };

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const isId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const isMoney = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e9;

// What the owner reads when a request cannot be answered the way they asked. The screen can show its own
// wording from `reason`; these are the plain default.
const MESSAGES: Record<string, string> = {
  not_found: "That request is no longer there.",
  already_answered: "Someone already answered this.",
  expired: "This request ran out. Ask the table to send it again.",
  session_closed: "The table closed before this was answered.",
  table_changed: "This table has changed. Look at it again.",
  withdrawn: "The table changed this order before you answered. If they send it again, it shows here.",
  superseded: "A newer party is at this table, so this one cannot continue.",
  too_late: "It is too late for that.",
  revoked: "This table was reset, so nobody can continue the old tab.",
  table_in_use: "The table has started something new.",
  no_tab: "The tab to continue is no longer open.",
  tab_changed: "The tab changed. Look at it again.",
  price_changed: "The total changed. Look at it again before answering.",
  dishes_unavailable: "Some dishes are sold out now.",
  unpaid_tab: "This table has an unpaid tab. Choose to continue it or write it off.",
  undo_over: "The time to undo this has passed.",
  device_gone: "That phone is no longer on the list.",
  order_conflict: "The order changed at the same moment. Try again.",
  busy: "The table is busy right now. Try again.",
  not_allowed: "You cannot do that here.",
  no_session: "This table has nobody on it.",
  not_open: "That tab is already settled.",
};

const refused = (result: { ok: false; reason: string } & Record<string, unknown>): SessionActionResult<never> => {
  const { ok: _ok, reason, ...details } = result;
  void _ok;
  return {
    success: false,
    error: MESSAGES[reason] ?? "That did not work. Try again.",
    reason,
    ...(Object.keys(details).length ? { details } : {}),
  };
};

// The same caches a station press or a payment drops: the owner's order screen and the analytics read the
// orders these actions create, settle or close.
function invalidate(businessId: string) {
  revalidatePath("/owner-dashboard/order");
  revalidateTag(`order-tables-${businessId}`, { expire: 0 });
  revalidateTag(`revenue-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`menu-item-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`peak-hours-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`item-combinations-analytics-${businessId}`, { expire: 0 });
  notifyAnalyticsUpdate(businessId);
}

// Whoever runs the restaurant (the owner, or an admin). Two permissions, because they are not the same risk:
// `session:answer` (see the board, answer a guest's request: a waiter the owner has allowed may) and `session:write-off`
// (cancel an order, close or clear a table, remove a guest, write off a bill: the owner and an admin only, never granted).
// The entitlement travels with the call into the service, which checks it again inside its transaction: a waiter the owner
// had allowed, and then stopped, cannot finish what is already running.
type Who = { businessId: string; userId: string; entitlement: Entitlement; audit: AuditContext } | { error: string };
type Checked = Awaited<ReturnType<typeof requirePermission>>;
// `audit` travels with the call into each service, which writes the record of the decision in its own transaction.
async function entitled(check: Checked, permission: "session:answer" | "session:write-off"): Promise<Who> {
  return check.ok
    ? {
        businessId: check.businessId,
        userId: check.userId,
        entitlement: { role: check.role, businessId: check.businessId, permission },
        audit: await auditContextFrom(check),
      }
    : { error: check.error };
}
// One helper per permission, each calling requirePermission with its own literal, so the entry-point guard test can read it.
async function answerer(): Promise<Who> {
  return entitled(await requirePermission("session:answer"), "session:answer");
}
async function closer(): Promise<Who> {
  return entitled(await requirePermission("session:write-off"), "session:write-off");
}

const unexpected = (what: string, error: unknown): SessionActionResult<never> => {
  if (error instanceof EntitlementLost) return { success: false, error: error.message };
  console.error(`Error ${what}:`, error);
  return { success: false, error: "Something went wrong. Try again." };
};

export type SessionBoard = {
  // customer ordering is switched on for this restaurant; the screen shows the Requests tab only then
  // (or while something is still live after it was switched off)
  orderingEnabled: boolean;
  // the owner paused it: guests can look at the menu, nothing new is sent
  orderingPaused: boolean;
  firstOrders: FirstOrderCard[];
  largeOrders: LargeOrderCard[];
  resumes: ResumeCard[];
  joins: OwnerRequestCard[];
  sessions: StaffSession[];
  // tables with a phone blocked for the day, to be let back in (their table is closed, so no card has Reset)
  blockedTables: BlockedTable[];
  // Who is at each table and who is asking (plan next-party 3.7): the only part of the board with names, and only
  // names given on the screen that says the restaurant sees them. This board is for whoever may answer requests (answerer()).
  people: OwnerPeople;
};

// Everything the owner is being asked, and which tables are live. The cards themselves carry no name (they are the
// same as the bell's and the other staff reads); the names the owner may see are apart, in `people`.
export async function getSessionBoard(): Promise<SessionActionResult<SessionBoard>> {
  try {
    const who = await answerer();
    if ("error" in who) return { success: false, error: who.error };
    const [enabled, firstOrders, largeOrders, resumes, joins, sessions, blockedTables, people] = await Promise.all([
      pool.query<{ on: boolean; paused: boolean }>(
        `SELECT coalesce((SELECT customer_ordering_enabled FROM public.business_settings WHERE business_id = $1), false) AS on,
                coalesce((SELECT ordering_paused FROM public.business_settings WHERE business_id = $1), false) AS paused`,
        [who.businessId],
      ),
      listFirstOrderCards(who.businessId),
      listLargeOrderCards(who.businessId),
      listResumeCards(who.businessId),
      listOwnerRequests(who.businessId),
      readStaffSessions(who.businessId),
      readBlockedTables(who.businessId),
      readOwnerPeople(who.businessId),
    ]);
    return {
      success: true,
      data: { orderingEnabled: enabled.rows[0].on, orderingPaused: enabled.rows[0].paused, firstOrders, largeOrders, resumes, joins, sessions, blockedTables, people },
    };
  } catch (error) {
    return unexpected("reading the session board", error);
  }
}

// Accept or decline a table's first order. Accept names the total on the card in front of the owner, and when
// the table has an unpaid bill, which bill and what to do with it (plan next-party 6.3: `bill`; `unpaidTab` is the
// answer of an owner screen from before bills were named). Decline gives the group its list back as a draft; the owner's
// screen asks first, so there is no undo. "undo_decline" is kept for one release for owner screens of the previous
// build and is always answered "already answered".
export async function answerFirstOrder(data: {
  requestId: string;
  decision: "accept" | "decline" | "undo_decline";
  expectedTotal?: number;
  bill?: { kind: string; orderId?: string };
  unpaidTab?: "continue" | "write_off";
}): Promise<SessionActionResult<{ decision: string; orderId?: string }>> {
  try {
    const who = await answerer();
    if ("error" in who) return { success: false, error: who.error };
    if (!isId(data?.requestId)) return { success: false, error: "That request is not valid." };
    const base = { requestId: data.requestId, ...who };
    let result;
    if (data.decision === "accept") {
      if (!isMoney(data.expectedTotal)) return { success: false, error: "The total is missing." };
      if (data.unpaidTab !== undefined && data.unpaidTab !== "continue" && data.unpaidTab !== "write_off") {
        return { success: false, error: "Choose what to do with the unpaid tab." };
      }
      // The bill's shape is checked here; its kind is checked by the service, which refuses a kind it does not know
      // with nothing changed (an answer from a later build after a rollback).
      // A new bill ("new", plan next-party D25) names none: it is for this group, whatever is at the table.
      let bill: { kind: string; orderId?: string } | undefined;
      if (data.bill !== undefined) {
        if (typeof data.bill?.kind !== "string" || data.bill.kind.length > 40) {
          return { success: false, error: "Choose what to do with the unpaid bill." };
        }
        if (data.bill.kind === "new") bill = { kind: "new" };
        else if (!isId(data.bill.orderId)) return { success: false, error: "Choose what to do with the unpaid bill." };
        else bill = { kind: data.bill.kind, orderId: data.bill.orderId };
      }
      result = await decideFirstOrder({ ...base, decision: "accept", expectedTotal: data.expectedTotal, bill, unpaidTab: data.unpaidTab });
    } else if (data.decision === "decline" || data.decision === "undo_decline") {
      result = await decideFirstOrder({ ...base, decision: data.decision });
    } else {
      return { success: false, error: "Choose accept or decline." };
    }
    if (!result.ok) return refused(result);
    invalidate(who.businessId);
    return { success: true, data: { decision: result.decision, orderId: result.orderId } };
  } catch (error) {
    return unexpected("answering a first order", error);
  }
}

export async function answerLargeOrder(data: {
  requestId: string;
  decision: "accept" | "decline";
  expectedTotal?: number;
}): Promise<SessionActionResult<{ decision: string; orderId?: string }>> {
  try {
    const who = await answerer();
    if ("error" in who) return { success: false, error: who.error };
    if (!isId(data?.requestId)) return { success: false, error: "That request is not valid." };
    if (data.decision !== "accept" && data.decision !== "decline") return { success: false, error: "Choose accept or decline." };
    if (data.decision === "accept" && !isMoney(data.expectedTotal)) return { success: false, error: "The total is missing." };
    const result = await decideLargeOrder({ requestId: data.requestId, ...who, decision: data.decision, expectedTotal: data.expectedTotal });
    if (!result.ok) return refused(result);
    invalidate(who.businessId);
    return { success: true, data: { decision: result.decision, orderId: result.orderId } };
  } catch (error) {
    return unexpected("answering a large order", error);
  }
}

// Let a party whose table went idle continue the same tab. Accept is bound to the tab total on the card.
export async function answerResume(data: {
  requestId: string;
  decision: "accept" | "decline";
  expectedTotal?: number;
}): Promise<SessionActionResult<{ decision: string; sessionId?: string }>> {
  try {
    const who = await answerer();
    if ("error" in who) return { success: false, error: who.error };
    if (!isId(data?.requestId)) return { success: false, error: "That request is not valid." };
    if (data.decision !== "accept" && data.decision !== "decline") return { success: false, error: "Choose accept or decline." };
    if (data.decision === "accept" && !isMoney(data.expectedTotal)) return { success: false, error: "The total is missing." };
    const result = await decideResume({ requestId: data.requestId, ...who, decision: data.decision, expectedTotal: data.expectedTotal });
    if (!result.ok) return refused(result);
    invalidate(who.businessId);
    return { success: true, data: { decision: result.decision, sessionId: result.sessionId } };
  } catch (error) {
    return unexpected("answering a resume request", error);
  }
}

// A join the captain did not answer for 60 seconds. "give_table" hands the table to that phone.
export async function answerJoin(data: {
  requestId: string;
  decision: "allow" | "decline" | "give_table" | "seat_new";
}): Promise<SessionActionResult<{ decision: string; sessionId?: string }>> {
  try {
    const who = await answerer();
    if ("error" in who) return { success: false, error: who.error };
    if (!isId(data?.requestId)) return { success: false, error: "That request is not valid." };
    if (data.decision !== "allow" && data.decision !== "decline" && data.decision !== "give_table" && data.decision !== "seat_new") {
      return { success: false, error: "Choose allow, decline, give the table or seat them as a new group." };
    }
    const result = await decideJoinRequest({
      requestId: data.requestId,
      decision: data.decision,
      by: { kind: "owner", userId: who.userId, businessId: who.businessId, entitlement: who.entitlement, audit: who.audit },
    });
    if (!result.ok) return refused(result);
    revalidatePath("/owner-dashboard/order");
    return { success: true, data: { decision: result.decision, sessionId: result.sessionId } };
  } catch (error) {
    return unexpected("answering a join request", error);
  }
}

// Take a guest off the table by their number. The owner can remove anyone the captain admitted or the
// previous captain admitted; the guest's name is cleared with it.
export async function removeGuest(data: { sessionId: string; guestNumber: number }): Promise<SessionActionResult<object>> {
  try {
    const who = await closer();
    if ("error" in who) return { success: false, error: who.error };
    if (!isId(data?.sessionId) || !Number.isInteger(data.guestNumber) || data.guestNumber < 1) {
      return { success: false, error: "That guest is not valid." };
    }
    const result = await removeMember({
      sessionId: data.sessionId,
      guestNumber: data.guestNumber,
      by: { kind: "owner", userId: who.userId, businessId: who.businessId, entitlement: who.entitlement, audit: who.audit },
    });
    if (!result.ok) return refused(result);
    revalidatePath("/owner-dashboard/order");
    return { success: true, data: {} };
  } catch (error) {
    return unexpected("removing a guest", error);
  }
}

// Close the table's session (the owner's "Stop phone orders"), or reset it. The owner's screen no longer offers the
// reset (its "Cancel order" is `cancelOrder`); it stays for a screen of the previous build. A reset also lets blocked phones back, takes away every
// earlier party's right to continue the old tab (plan 7.4) and wipes the table's orders; a close leaves
// all of that as it is. A reset is "cancel and write off the unpaid bill", so it needs the owner's reason and
// the bill they were shown when they confirmed: its amount, the bill itself and the table session it belongs to.
// The service checks all three under the table's locks and changes nothing if any is different by then (a new round
// came in, or another party's bill took its place), so a late or repeated confirmation cannot hit a different bill.
export async function closeTable(data: {
  tableId: string;
  /** The group on the card the owner tapped (a table can hold a group starting and one ordering). */
  sessionId?: string;
  reset?: boolean;
  note?: string;
  expectedTotal?: number;
  expectedOrderId?: string | null;
  expectedSessionId?: string | null;
}): Promise<SessionActionResult<{ closed: boolean }>> {
  try {
    const who = await closer();
    if ("error" in who) return { success: false, error: who.error };
    if (!isId(data?.tableId)) return { success: false, error: "That table is not valid." };
    if (data.sessionId !== undefined && !isId(data.sessionId)) return { success: false, error: "That table is not valid." };
    let note: string | undefined;
    let expectedTotal: number | undefined;
    let expectedOrderId: string | null | undefined;
    let expectedSessionId: string | null | undefined;
    if (data.reset) {
      const clean = cleanWriteOffNote(data.note);
      if (!clean) {
        return { success: false, error: `Write why the bill is being written off (${WRITE_OFF_NOTE_MIN} to ${WRITE_OFF_NOTE_MAX} characters).` };
      }
      const which = "Reload the screen and try again: it did not say which bill was being written off.";
      if (typeof data.expectedTotal !== "number" || !Number.isFinite(data.expectedTotal) || data.expectedTotal < 0) return { success: false, error: which };
      if (data.expectedSessionId !== null && !isId(data.expectedSessionId)) return { success: false, error: which };
      if (data.expectedOrderId !== null && !isId(data.expectedOrderId)) return { success: false, error: which };
      note = clean;
      expectedTotal = data.expectedTotal;
      expectedOrderId = data.expectedOrderId;
      expectedSessionId = data.expectedSessionId;
    }
    // Another restaurant's table is "not found" here like everywhere else, and changes nothing.
    const mine = await pool.query(`SELECT 1 FROM public.restaurant_tables WHERE id = $1 AND business_id = $2`, [data.tableId, who.businessId]);
    if (!mine.rowCount) return refused({ ok: false, reason: "not_found" });
    const result = await closeTableSession({
      ...who,
      tableId: data.tableId,
      sessionId: data.sessionId,
      reason: data.reset ? "owner_reset" : "owner_closed",
      note,
      expectedTotal,
      expectedOrderId,
      expectedSessionId,
    });
    if (result.busy) return { success: false, error: "This table's order is being changed just now. Try again in a moment." };
    if (result.changed) {
      return {
        success: false,
        error: result.changed.replaced
          ? `This table has a different bill now (${money(result.changed.total)}). Nothing was written off. Look at it again.`
          : `The bill changed while you were looking: it is now ${money(result.changed.total)}. Nothing was written off. Check it and try again.`,
      };
    }
    invalidate(who.businessId);
    return { success: true, data: { closed: result.closed } };
  } catch (error) {
    return unexpected("closing a table", error);
  }
}

// Lets the phones blocked at a table back in (the owner's "Let it back in" on the Blocked phones list). Only the
// block is lifted: a live session at the table and any party's right to continue a tab are left as they are.
export async function unblockPhones(data: { tableId: string }): Promise<SessionActionResult<{ unblocked: number }>> {
  try {
    const who = await closer();
    if ("error" in who) return { success: false, error: who.error };
    if (!isId(data?.tableId)) return { success: false, error: "That table is not valid." };
    // Another restaurant's table is "not found" here like everywhere else, and changes nothing.
    const mine = await pool.query(`SELECT 1 FROM public.restaurant_tables WHERE id = $1 AND business_id = $2`, [data.tableId, who.businessId]);
    if (!mine.rowCount) return refused({ ok: false, reason: "not_found" });
    const result = await unblockTablePhones({ ...who, tableId: data.tableId });
    return { success: true, data: result };
  } catch (error) {
    return unexpected("letting a blocked phone back in", error);
  }
}

// "Cancel order" on a phone group's card (plan next-party D33): the dishes nobody has started are cancelled; anything
// being made, ready or served stays on the bill and is charged. When nothing is left the table closes. `expectedOrderId`
// is the group's bill as the screen showed it (null: none yet); a different bill by now changes nothing.
export async function cancelOrder(data: {
  sessionId: string;
  expectedOrderId: string | null;
}): Promise<SessionActionResult<{ cancelled: number; kept: { dishes: number; total: number }; closed: boolean }>> {
  try {
    const who = await closer();
    if ("error" in who) return { success: false, error: who.error };
    if (!isId(data?.sessionId)) return { success: false, error: "That table is not valid." };
    if (data.expectedOrderId !== null && !isId(data.expectedOrderId)) {
      return { success: false, error: "Reload the screen and try again: it did not say which bill." };
    }
    const result = await cancelGroupOrder({ ...who, sessionId: data.sessionId, expectedOrderId: data.expectedOrderId });
    if (!result.ok && result.reason === "changed") {
      return { success: false, reason: "changed", error: "This table has a different bill now. Nothing was cancelled. Look at it again." };
    }
    if (!result.ok && result.reason === "no_session") {
      return { success: false, reason: "no_session", error: "This table is no longer ordering. Nothing was cancelled." };
    }
    if (!result.ok) return refused(result);
    invalidate(who.businessId);
    return { success: true, data: { cancelled: result.cancelled, kept: result.kept, closed: result.closed } };
  } catch (error) {
    return unexpected("cancelling an order", error);
  }
}

// "Seat the next group" (plan next-party 3.3, D28): the group stops ordering from its phones and pays its own bill at the
// counter, and the next group that scans starts a new order. Nothing is cancelled: the bill stays open, and the dishes
// still being made stay on it and in the kitchen (they are returned, for the owner's message). `expectedOrderId` is the
// group's bill as the card showed it (null: none yet); a different bill by now changes nothing.
export async function seatNextGroup(data: {
  sessionId: string;
  expectedOrderId: string | null;
}): Promise<SessionActionResult<{ notServed: DishNotServed[] }>> {
  try {
    const who = await closer();
    if ("error" in who) return { success: false, error: who.error };
    if (!isId(data?.sessionId)) return { success: false, error: "That table is not valid." };
    if (data.expectedOrderId !== null && !isId(data.expectedOrderId)) {
      return { success: false, error: "Reload the screen and try again: it did not say which bill." };
    }
    const result = await seatGroup({ ...who, sessionId: data.sessionId, expectedOrderId: data.expectedOrderId });
    if (!result.ok && result.reason === "changed") {
      return { success: false, reason: "changed", error: "This table has a different bill now. Nothing was changed. Look at it again." };
    }
    if (!result.ok && (result.reason === "not_ordering" || result.reason === "not_found")) {
      return { success: false, reason: "no_session", error: "This group is no longer ordering. Nothing was changed." };
    }
    if (!result.ok) return refused(result);
    invalidate(who.businessId);
    return { success: true, data: { notServed: result.notServed } };
  } catch (error) {
    return unexpected("seating the next group", error);
  }
}

// "Nobody at this table?" (two minutes after Accept): one tap takes the first order back, closes the
// session and blocks that phone for a day.
export async function nobodyAtThisTable(data: { tableId: string }): Promise<SessionActionResult<{ cancelledLines: number }>> {
  try {
    const who = await closer();
    if ("error" in who) return { success: false, error: who.error };
    if (!isId(data?.tableId)) return { success: false, error: "That table is not valid." };
    const result = await nobodyAtTable({ ...who, tableId: data.tableId });
    if (!result.ok) return refused(result);
    invalidate(who.businessId);
    return { success: true, data: { cancelledLines: result.cancelledLines } };
  } catch (error) {
    return unexpected("taking back a first order", error);
  }
}

// Clear an unpaid bill as a loss (Orders -> Tables, "Write off"; never counted as revenue). The owner says why, and
// confirms the amount they were shown: a bill that changed since is left alone. An open session over it closes too.
export async function writeOffUnpaidTab(data: { orderId: string; note: string; expectedTotal: number }): Promise<SessionActionResult<{ tabTotal: number; empty: boolean }>> {
  try {
    const who = await closer();
    if ("error" in who) return { success: false, error: who.error };
    if (!isId(data?.orderId)) return { success: false, error: "That tab is not valid." };
    const note = cleanWriteOffNote(data.note);
    if (!note) {
      return { success: false, error: `Write why the bill is being written off (${WRITE_OFF_NOTE_MIN} to ${WRITE_OFF_NOTE_MAX} characters).` };
    }
    if (typeof data.expectedTotal !== "number" || !Number.isFinite(data.expectedTotal) || data.expectedTotal < 0) {
      return { success: false, error: "Reload the screen and try again: it did not say which bill was being written off." };
    }
    const result = await writeOffTab({ ...who, orderId: data.orderId, note, expectedTotal: data.expectedTotal });
    if (!result.ok && result.reason === "bill_changed") {
      return { success: false, error: `The bill changed while you were looking: it is now ${money(result.tabTotal)}. Nothing was written off. Check it and try again.` };
    }
    if (!result.ok) return refused(result);
    invalidate(who.businessId);
    return { success: true, data: { tabTotal: result.tabTotal, empty: result.empty } };
  } catch (error) {
    return unexpected("writing off a tab", error);
  }
}
