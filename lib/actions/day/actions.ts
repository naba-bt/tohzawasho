"use server";
// lib/actions/day/actions.ts
// Close, reopen and read the business day (docs/plans/business-day-close.md): the guarded entry points the Revenue card calls.

import { revalidatePath, revalidateTag } from "next/cache";
import { requirePermission } from "@/lib/auth/roles";
import { auditContextFrom } from "@/lib/audit/context";
import { recordAudit } from "@/lib/audit/record";
import { dayCloseEnabled } from "@/lib/billing/switches";
import { pool } from "@/lib/db";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import { can } from "@/lib/auth/permissions";
import { getEffectivePermissions } from "@/lib/auth/roles";
import { closeDay as closeDayService, listDays, listReopens, listUnpaidTables, readOpenDay, reopenLatestDay } from "@/lib/day/service";
import type { ClosedDay, OpenDay, ReopenedDay, UnpaidTable } from "@/lib/day/service";

// The same tags a payment drops, so the Revenue card and everything built on it are right on the next read.
function invalidateAnalyticsCache(businessId: string) {
  revalidateTag(`revenue-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`menu-item-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`peak-hours-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`item-combinations-analytics-${businessId}`, { expire: 0 });
}

const figuresDetail = (d: ClosedDay) => ({
  label: d.label,
  opened_at: d.openedAt,
  closed_at: d.closedAt,
  revenue: d.revenue,
  cash: d.cash,
  bank: d.bank,
  orders: d.orders,
  closed_by: d.closedByLabel,
});

/** The open day, for the Revenue card. Whoever sees the Dashboard (`analytics:view`) reads it. */
export async function getOpenDay(): Promise<{ success: boolean; day?: OpenDay | null; error?: string }> {
  try {
    const access = await requirePermission("analytics:view");
    if (!access.ok) return { success: false, error: access.error };
    return { success: true, day: await readOpenDay(pool, access.businessId) };
  } catch (error) {
    console.error("Error reading the open day:", error);
    return { success: false, error: "Could not read the open day" };
  }
}

/** What the Revenue card needs in one read: the switch, who may close and reopen, the open day and the last closed one. */
export interface DayCard {
  enabled: boolean;
  canClose: boolean;
  canReopen: boolean;
  openDay: OpenDay | null;
  lastClosed: ClosedDay | null;
}

export async function getDayCard(): Promise<{ success: boolean; card?: DayCard; error?: string }> {
  try {
    const access = await requirePermission("analytics:view");
    if (!access.ok) return { success: false, error: access.error };
    const effective = await getEffectivePermissions();
    const role = effective?.role ?? null;
    const enabled = dayCloseEnabled();
    const [openDay, last] = await Promise.all([readOpenDay(pool, access.businessId), listDays(pool, access.businessId, 1)]);
    return {
      success: true,
      card: {
        enabled,
        canClose: enabled && can(role, "day:close"),
        canReopen: can(role, "day:reopen"),
        openDay,
        lastClosed: last[0] ?? null,
      },
    };
  } catch (error) {
    console.error("Error reading the day card:", error);
    return { success: false, error: "Could not read the day" };
  }
}

/** The tables with an unpaid bill, for the close's warning. Read by whoever may close. */
export async function getUnpaidTables(): Promise<{ success: boolean; tables?: UnpaidTable[]; error?: string }> {
  try {
    const access = await requirePermission("day:close");
    if (!access.ok) return { success: false, error: access.error };
    return { success: true, tables: await listUnpaidTables(pool, access.businessId) };
  } catch (error) {
    console.error("Error reading the unpaid tables:", error);
    return { success: false, error: "Could not read the unpaid tables" };
  }
}

/** The closed days (Past days). */
export async function getPastDays(): Promise<{ success: boolean; days?: ClosedDay[]; error?: string }> {
  try {
    const access = await requirePermission("analytics:view");
    if (!access.ok) return { success: false, error: access.error };
    return { success: true, days: await listDays(pool, access.businessId) };
  } catch (error) {
    console.error("Error reading the closed days:", error);
    return { success: false, error: "Could not read the closed days" };
  }
}

/** The reopens (Reopened days). Only the person who may reopen reads them. */
export async function getReopenedDays(): Promise<{ success: boolean; reopens?: ReopenedDay[]; error?: string }> {
  try {
    const access = await requirePermission("day:reopen");
    if (!access.ok) return { success: false, error: access.error };
    return { success: true, reopens: await listReopens(pool, access.businessId) };
  } catch (error) {
    console.error("Error reading the reopened days:", error);
    return { success: false, error: "Could not read the reopened days" };
  }
}

/**
 * Close the open day. `day:close` (the owner and the restaurant admin, never delegated), on top of the Dashboard the card lives
 * on (`analytics:view`, which the owner grants the counter admin). Off until DAY_CLOSE_ENABLED=true.
 */
export async function closeDay(input: { countedCash?: number | null; note?: string | null } = {}): Promise<{
  success: boolean;
  day?: ClosedDay;
  difference?: number | null;
  error?: string;
}> {
  try {
    const access = await requirePermission("day:close");
    if (!access.ok) return { success: false, error: access.error };
    const dashboard = await requirePermission("analytics:view");
    if (!dashboard.ok) return { success: false, error: dashboard.error };
    if (!dayCloseEnabled()) return { success: false, error: "Closing the day is not switched on yet" };

    const audit = await auditContextFrom(access);
    // The audit row is written in the close's own transaction: a day that cannot be recorded is not closed.
    const result = await closeDayService({
      businessId: access.businessId,
      actorId: access.userId,
      actorLabel: audit.actorLabel ?? access.userId,
      countedCash: input.countedCash,
      note: input.note,
      record: async (db, { day, difference }) => {
        await recordAudit(db, audit, {
          action: "day.close",
          target: { type: "business_day", id: day.id, label: `the day of ${day.label}` },
          detail: { ...figuresDetail(day), counted_cash: day.countedCash ?? "", difference: difference ?? "" },
        });
      },
    });
    if (!result.ok) return { success: false, error: result.error };

    invalidateAnalyticsCache(access.businessId);
    notifyAnalyticsUpdate(access.businessId);
    revalidatePath("/owner-dashboard/dashboard");
    return { success: true, day: result.day, difference: result.difference };
  } catch (error) {
    console.error("Error closing the day:", error);
    return { success: false, error: "Could not close the day" };
  }
}

/** Reopen the latest closed day: the owner only. Works while the switch is off, like every read. */
export async function reopenDay(input: { dayId?: string } = {}): Promise<{ success: boolean; day?: ClosedDay; error?: string }> {
  try {
    const access = await requirePermission("day:reopen");
    if (!access.ok) return { success: false, error: access.error };

    const audit = await auditContextFrom(access);
    const result = await reopenLatestDay({
      businessId: access.businessId,
      actorId: access.userId,
      actorLabel: audit.actorLabel ?? access.userId,
      dayId: input.dayId,
      record: async (db, day) => {
        await recordAudit(db, audit, {
          action: "day.reopen",
          target: { type: "business_day", id: day.id, label: `the day of ${day.label}` },
          detail: figuresDetail(day),
        });
      },
    });
    if (!result.ok) return { success: false, error: result.error };

    invalidateAnalyticsCache(access.businessId);
    notifyAnalyticsUpdate(access.businessId);
    revalidatePath("/owner-dashboard/dashboard");
    return { success: true, day: result.day };
  } catch (error) {
    console.error("Error reopening the day:", error);
    return { success: false, error: "Could not reopen the day" };
  }
}
