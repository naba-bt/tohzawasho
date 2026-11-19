// The practice table (plan 9.6, E64; migration 028). "Try it" puts a pretend order on a pretend table named TEST
// so the owner and the staff can rehearse the whole flow: the ticket arrives on the kitchen and bar screens,
// is started, made ready and served, all through the real code. The database makes sure it is never paid and
// never counted (028), and deletes it when the owner ends the practice or after a few hours.

import { pool, withTransaction } from "@/lib/db";
import { placeStaffOrder, type Station } from "@/lib/orders/service";
import { randomUUID } from "node:crypto";

export const PRACTICE_TABLE_NAME = "TEST";

export type PracticeState = {
  /** A practice order is on the screens right now. */
  active: boolean;
  lines: Array<{ station: Station; item_name: string; quantity: number; status: string }>;
};

export type StartPracticeResult = { ok: true; stations: Station[] } | { ok: false; error: string };

// One dish per station that the restaurant really makes: the first available dish of its menu. With one
// kitchen there is one line; with a separate bar, a kitchen line and a bar line, so each screen has something.
async function pickPracticeLines(businessId: string) {
  const { rows } = await pool.query<{
    menu_item_id: string;
    item_name: string;
    size_id: string;
    size_name: string;
    price: string;
    station: Station;
  }>(
    `SELECT mi.id AS menu_item_id, mi.name AS item_name, s.id AS size_id, s.size_name, s.price,
            public.effective_station(mc.business_id, mi.id) AS station
       FROM public.menu_items mi
       JOIN public.menu_categories mc ON mc.id = mi.category_id
       JOIN public.menu_item_sizes s ON s.item_id = mi.id
      WHERE mc.business_id = $1
        AND mc.is_active IS NOT FALSE
        AND mi.is_available IS NOT FALSE
      ORDER BY mc.display_order, mi.display_order, s.display_order`,
    [businessId],
  );
  const byStation = new Map<Station, (typeof rows)[number]>();
  for (const row of rows) if (!byStation.has(row.station)) byStation.set(row.station, row);
  return [...byStation.values()].map((r) => ({
    station: r.station,
    line: {
      menu_item_id: r.menu_item_id,
      size_id: r.size_id,
      item_name: r.item_name,
      size_name: r.size_name,
      unit_price: Number(r.price),
      quantity: 1,
      note: null,
    },
  }));
}

export async function startPractice(input: { businessId: string; userId: string }): Promise<StartPracticeResult> {
  const picks = await pickPracticeLines(input.businessId);
  if (picks.length === 0) {
    return { ok: false, error: "Add a dish to your menu first, then try again." };
  }

  // The practice table (made once, archived and inactive so every table list already hides it) and a clean
  // start: an earlier practice order is removed first. One restaurant at a time, so two taps cannot both create it.
  const tableId = await withTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('tohzawasho:practice'), hashtext($1))`, [input.businessId]);
    const found = await client.query<{ id: string }>(
      `SELECT id FROM public.restaurant_tables WHERE business_id = $1 AND is_test`,
      [input.businessId],
    );
    await client.query(`SELECT public.end_practice($1)`, [input.businessId]);
    if (found.rows[0]) return found.rows[0].id;
    const made = await client.query<{ id: string }>(
      `INSERT INTO public.restaurant_tables (business_id, table_number, is_active, archived_at, is_test)
       VALUES ($1, $2, false, now(), true) RETURNING id`,
      [input.businessId, PRACTICE_TABLE_NAME],
    );
    return made.rows[0].id;
  });

  const placed = await placeStaffOrder({
    businessId: input.businessId,
    userId: input.userId,
    tableId,
    lines: picks.map((p) => p.line),
    specialNote: null,
    gstRate: 0,
    serviceChargeRate: 0,
    clientRequestId: `practice-${randomUUID()}`,
  });
  if (!placed.ok) {
    return { ok: false, error: "A practice order is already on the screens. End it first." };
  }
  return { ok: true, stations: picks.map((p) => p.station) };
}

/** What the practice looks like now, for the owner's card: each line and where it has got to. */
export async function readPractice(businessId: string): Promise<PracticeState> {
  const { rows } = await pool.query<{ station: Station; item_name: string; quantity: number; status: string }>(
    `SELECT i.station, i.item_name, i.quantity, i.status
       FROM public.order_items i
       JOIN public.orders o ON o.id = i.order_id AND o.business_id = i.business_id
      WHERE i.business_id = $1 AND o.is_test
      ORDER BY i.seq`,
    [businessId],
  );
  return { active: rows.length > 0, lines: rows };
}

/** Ends the practice: the pretend order and its lines are deleted. Returns how many orders were removed. */
export async function endPractice(businessId: string): Promise<number> {
  const { rows } = await pool.query<{ removed: number }>(`SELECT public.end_practice($1) AS removed`, [businessId]);
  return rows[0].removed;
}
