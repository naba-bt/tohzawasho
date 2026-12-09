// The shared list of a table ("Our order", plan 7.2 and 8.2): the unsent dishes everyone admitted to
// the table can see, add to and change, kept on the server with its draft or session. Names are shown
// only to the people at the table, from the member record; a row stores no name.

import { pool, withTransaction } from "@/lib/db";
import { ratesFor, type Rates } from "@/lib/sessions/rates";
import { takeawayEnabled } from "@/lib/billing/switches";
import { totalWithCharges as chargesTotal } from "@/lib/billing/money";
import { resolveMember, audit, groupBill, type Db } from "@/lib/sessions/service";

export const MAX_ROWS_IN_LIST = 30;
export const MAX_QUANTITY = 20;
export const MAX_NOTE_LENGTH = 200;

export type BasketError =
  | "not_a_member"
  | "list_locked"
  | "bad_quantity"
  | "note_too_long"
  | "dish_unavailable"
  | "takeaway_off"
  | "list_full"
  | "not_found"
  | "not_allowed"
  | "row_changed"
  | "bad_request_key";

type Result<T = object> = ({ ok: true } & T) | { ok: false; reason: BasketError };

const validQuantity = (q: number) => Number.isInteger(q) && q >= 1 && q <= MAX_QUANTITY;
const cleanNote = (note: string | null | undefined) => {
  const trimmed = note?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

// A dish can be put on the list when it is this restaurant's, available, not hidden, in an active category, and
// the size belongs to it.
export async function dishIsOrderable(db: Db, businessId: string, menuItemId: string, sizeId: string): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1 FROM public.menu_items mi
       JOIN public.menu_categories mc ON mc.id = mi.category_id
       JOIN public.menu_item_sizes sz ON sz.item_id = mi.id
      WHERE mi.id = $1 AND sz.id = $2 AND mc.business_id = $3
        AND coalesce(mi.is_available, true) AND NOT coalesce(mi.is_hidden, false) AND coalesce(mc.is_active, true)`,
    [menuItemId, sizeId, businessId],
  );
  return rows.length > 0;
}

// `requestKey` (audit F04, issue #121): made up by the phone for one press of Add and sent again if the answer was lost.
// A key this device has already used is answered with the row that request made, so a repeated request adds the dish
// once. The record of the key (basket_add_requests) outlives the row: if the row was removed meanwhile (the captain, a
// second tab), the retry still adds nothing and the dish stays off the list. Without a key (a page from before this)
// every request adds.
export async function addToBasket(input: {
  cookieToken: string | undefined;
  menuItemId: string;
  sizeId: string;
  quantity: number;
  note?: string | null;
  requestKey?: string | null;
  /** The dish is to be packed to take away. Refused while takeaway is switched off. */
  toGo?: boolean;
}): Promise<Result<{ rowId: string; replayed: boolean }>> {
  if (!validQuantity(input.quantity)) return { ok: false, reason: "bad_quantity" };
  const toGo = input.toGo === true;
  if (toGo && !takeawayEnabled()) return { ok: false, reason: "takeaway_off" };
  const note = cleanNote(input.note);
  if (note && note.length > MAX_NOTE_LENGTH) return { ok: false, reason: "note_too_long" };
  const requestKey = input.requestKey ?? null;
  if (requestKey !== null && (requestKey.length < 8 || requestKey.length > 64)) return { ok: false, reason: "bad_request_key" };

  return withTransaction(async (db) => {
    const member = await resolveMember(db, input.cookieToken);
    if (!member) return { ok: false, reason: "not_a_member" } as const;
    // An add this device already made with this key: say so, and add nothing, even if its row is gone by now. Checked
    // before the other limits, because that request was already answered. Two requests with one key at the same
    // moment take turns (resolveMember holds the session row), so the second one finds the first one's record; the
    // primary key is the backstop.
    if (requestKey !== null) {
      const known = await db.query<{ row_id: string }>(
        `SELECT row_id FROM public.basket_add_requests WHERE device_id = $1 AND client_request_id = $2`,
        [member.device.id, requestKey],
      );
      if (known.rows[0]) return { ok: true, rowId: known.rows[0].row_id, replayed: true } as const;
    }
    // While the first order waits for the owner the list stays open: the first order is already held apart (its rows
    // were consumed by the held submission), so what is added now is the NEXT round, and the table cannot send it
    // until the owner has answered (send-rules.ts).
    if (!(await dishIsOrderable(db, member.session.businessId, input.menuItemId, input.sizeId))) {
      return { ok: false, reason: "dish_unavailable" } as const;
    }
    const count = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.basket_items WHERE session_id = $1 AND consumed_by_submission_id IS NULL`,
      [member.session.id],
    );
    if (count.rows[0].n >= MAX_ROWS_IN_LIST) return { ok: false, reason: "list_full" } as const;

    // Two portions of the same dish are two rows on purpose (plan 8.2). A dish to go is a row of its own too.
    const row = await db.query<{ id: string }>(
      `INSERT INTO public.basket_items (business_id, session_id, device_id, menu_item_id, size_id, quantity, note, to_go)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [member.session.businessId, member.session.id, member.device.id, input.menuItemId, input.sizeId, input.quantity, note, toGo],
    );
    if (requestKey !== null) {
      await db.query(`INSERT INTO public.basket_add_requests (device_id, client_request_id, row_id) VALUES ($1, $2, $3)`, [
        member.device.id,
        requestKey,
        row.rows[0].id,
      ]);
    }
    await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [member.session.id]);
    return { ok: true, rowId: row.rows[0].id, replayed: false } as const;
  });
}

// Who may change or remove a row: the member who added it, and the captain for any row.
async function ownRowOrCaptain(db: Db, cookieToken: string | undefined, rowId: string) {
  const member = await resolveMember(db, cookieToken);
  if (!member) return { ok: false as const, reason: "not_a_member" as const };
  const { rows } = await db.query<{ id: string; device_id: string; version: number; quantity: number }>(
    `SELECT id, device_id, version, quantity FROM public.basket_items
      WHERE id = $1 AND session_id = $2 AND consumed_by_submission_id IS NULL FOR UPDATE`,
    [rowId, member.session.id],
  );
  const row = rows[0];
  if (!row) return { ok: false as const, reason: "not_found" as const };
  if (row.device_id !== member.device.id && member.device.role !== "captain") return { ok: false as const, reason: "not_allowed" as const };
  return { ok: true as const, member, row };
}

// A quantity is changed by a step (audit F03, issue #121): "one more", "one less". The screen sends the step it saw the
// guest take, not the total it computed from its own, possibly old, copy of the row, so two screens that each press
// "one more" make two more. The step is applied here, under the row's lock, to the quantity the row has now. A step
// that takes the row to nothing removes it. `quantity` (an absolute total) still works for a page from before this.
export async function updateBasketRow(input: {
  cookieToken: string | undefined;
  rowId: string;
  quantity?: number;
  delta?: number;
  note?: string | null;
  /** Mark the row to take away (true) or to eat here (false). Marking it is refused while takeaway is switched off;
   *  taking the mark off is always allowed. The row stays a row of its own: it is not merged with a twin. */
  toGo?: boolean;
}): Promise<Result<{ version: number; quantity: number; removed: boolean }>> {
  if (input.toGo === true && !takeawayEnabled()) return { ok: false, reason: "takeaway_off" };
  if (input.quantity !== undefined && !validQuantity(input.quantity)) return { ok: false, reason: "bad_quantity" };
  if (input.delta !== undefined && (!Number.isInteger(input.delta) || input.delta === 0 || Math.abs(input.delta) > MAX_QUANTITY)) {
    return { ok: false, reason: "bad_quantity" };
  }
  if (input.delta !== undefined && input.quantity !== undefined) return { ok: false, reason: "bad_quantity" };
  const note = input.note === undefined ? undefined : cleanNote(input.note);
  if (note && note.length > MAX_NOTE_LENGTH) return { ok: false, reason: "note_too_long" };

  return withTransaction(async (db) => {
    const found = await ownRowOrCaptain(db, input.cookieToken, input.rowId);
    if (!found.ok) return { ok: false, reason: found.reason } as const;
    // The total the step leads to, from the row as it is NOW (the row is locked): the step, not the screen's copy.
    const next = input.delta !== undefined ? found.row.quantity + input.delta : (input.quantity ?? found.row.quantity);
    if (next > MAX_QUANTITY) return { ok: false, reason: "bad_quantity" } as const;
    if (next <= 0) {
      await db.query(`DELETE FROM public.basket_items WHERE id = $1`, [input.rowId]);
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [found.member.session.id]);
      await audit(db, { businessId: found.member.session.businessId, sessionId: found.member.session.id, deviceId: found.member.device.id, kind: "basket_removed" });
      return { ok: true, version: found.row.version, quantity: 0, removed: true } as const;
    }
    // The version moves on every change, so a Send that reviewed the old row is refused (plan 14.3).
    const updated = await db.query<{ version: number }>(
      `UPDATE public.basket_items
          SET quantity = $2,
              note = CASE WHEN $3::boolean THEN $4 ELSE note END,
              to_go = CASE WHEN $5::boolean THEN $6::boolean ELSE to_go END,
              version = version + 1, updated_at = now()
        WHERE id = $1 RETURNING version`,
      [input.rowId, next, note !== undefined, note ?? null, input.toGo !== undefined, input.toGo ?? false],
    );
    await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [found.member.session.id]);
    return { ok: true, version: updated.rows[0].version, quantity: next, removed: false } as const;
  });
}

// "Move N pieces of this row to the other side": `pieces` of it go to take away (`toGo` true) or back to eat here
// (`toGo` false). They join a row of the same dish, size and note on that side when the guest has one (so a table never
// shows two identical Takeaway rows), else they become a row of their own. The whole row moving, with no row to join,
// just changes its mark. All of it is one step, so a lost answer cannot lose a dish. Marking pieces to go is refused
// while takeaway is off; moving them back is always allowed.
export async function moveRowPieces(input: {
  cookieToken: string | undefined;
  rowId: string;
  toGo: boolean;
  pieces: number;
}): Promise<Result<{ movedRowId: string | null }>> {
  if (!Number.isInteger(input.pieces) || input.pieces < 1 || input.pieces > MAX_QUANTITY) return { ok: false, reason: "bad_quantity" };
  if (input.toGo && !takeawayEnabled()) return { ok: false, reason: "takeaway_off" };
  return withTransaction(async (db) => {
    const found = await ownRowOrCaptain(db, input.cookieToken, input.rowId);
    if (!found.ok) return { ok: false, reason: found.reason } as const;
    const { rows: own } = await db.query<{
      device_id: string; menu_item_id: string; size_id: string; note: string | null; to_go: boolean; quantity: number;
    }>(
      `SELECT device_id, menu_item_id, size_id, note, to_go, quantity FROM public.basket_items WHERE id = $1`,
      [input.rowId],
    );
    const row = own[0];
    if (input.pieces > row.quantity) return { ok: false, reason: "bad_quantity" } as const;
    // Already on that side: nothing to move.
    if (row.to_go === input.toGo) return { ok: true, movedRowId: null } as const;
    const whole = input.pieces === row.quantity;
    const twin = await db.query<{ id: string; quantity: number }>(
      `SELECT id, quantity FROM public.basket_items
        WHERE session_id = $1 AND consumed_by_submission_id IS NULL AND id <> $2 AND device_id = $3
          AND menu_item_id = $4 AND size_id = $5 AND note IS NOT DISTINCT FROM $6 AND to_go = $7
        ORDER BY created_at, id LIMIT 1 FOR UPDATE`,
      [found.member.session.id, input.rowId, row.device_id, row.menu_item_id, row.size_id, row.note, input.toGo],
    );
    const join = twin.rows[0] && twin.rows[0].quantity + input.pieces <= MAX_QUANTITY ? twin.rows[0] : null;
    let movedRowId: string | null;
    if (join) {
      // The version moves on every change, so a Send that reviewed the old row is refused (plan 14.3).
      await db.query(`UPDATE public.basket_items SET quantity = quantity + $2, version = version + 1, updated_at = now() WHERE id = $1`, [
        join.id,
        input.pieces,
      ]);
      movedRowId = join.id;
    } else if (whole) {
      await db.query(`UPDATE public.basket_items SET to_go = $2, version = version + 1, updated_at = now() WHERE id = $1`, [input.rowId, input.toGo]);
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [found.member.session.id]);
      return { ok: true, movedRowId: input.rowId } as const;
    } else {
      const count = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM public.basket_items WHERE session_id = $1 AND consumed_by_submission_id IS NULL`,
        [found.member.session.id],
      );
      if (count.rows[0].n >= MAX_ROWS_IN_LIST) return { ok: false, reason: "list_full" } as const;
      // Right after the row it came from in the list.
      const made = await db.query<{ id: string }>(
        `INSERT INTO public.basket_items (business_id, session_id, device_id, menu_item_id, size_id, quantity, note, to_go, created_at)
         SELECT business_id, session_id, device_id, menu_item_id, size_id, $2, note, $3, created_at + interval '1 microsecond'
           FROM public.basket_items WHERE id = $1
         RETURNING id`,
        [input.rowId, input.pieces, input.toGo],
      );
      movedRowId = made.rows[0].id;
    }
    if (whole) await db.query(`DELETE FROM public.basket_items WHERE id = $1`, [input.rowId]);
    else {
      await db.query(`UPDATE public.basket_items SET quantity = quantity - $2, version = version + 1, updated_at = now() WHERE id = $1`, [
        input.rowId,
        input.pieces,
      ]);
    }
    await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [found.member.session.id]);
    return { ok: true, movedRowId } as const;
  });
}

export async function removeBasketRow(input: { cookieToken: string | undefined; rowId: string }): Promise<Result> {
  return withTransaction(async (db) => {
    const found = await ownRowOrCaptain(db, input.cookieToken, input.rowId);
    if (!found.ok) return { ok: false, reason: found.reason } as const;
    await db.query(`DELETE FROM public.basket_items WHERE id = $1`, [input.rowId]);
    await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [found.member.session.id]);
    await audit(db, { businessId: found.member.session.businessId, sessionId: found.member.session.id, deviceId: found.member.device.id, kind: "basket_removed" });
    return { ok: true } as const;
  });
}

export type BasketRow = {
  id: string;
  version: number;
  menuItemId: string;
  sizeId: string;
  itemName: string;
  sizeName: string;
  unitPrice: number;
  quantity: number;
  note: string | null;
  /** To be packed to take away. Absent = eaten here. */
  toGo?: true;
  // who added it: the number for everyone, the name only because the reader is at the table
  addedBy: { guestNumber: number; nickname: string | null };
  mine: boolean;
  // whether this phone may change or remove the row: its own, or any as the captain (audit F13). The server checks the
  // same rule when the change arrives.
  canEdit: boolean;
  available: boolean;
};

export type BasketView = {
  locked: boolean;
  rows: BasketRow[];
  subtotal: number;
  total: number; // with the charges below
  /** The rates the next send is billed at: the tab's own when the table has one, else the restaurant's now (audit F06). */
  rates: Rates;
};

// Each charge rounded half-up to 2 decimals, then added (billing 3/5, #157): the one helper every total uses.
export const totalWithCharges = (subtotal: number, gstRate: number, serviceRate: number) =>
  chargesTotal(subtotal, gstRate, serviceRate);

// Our order as a member sees it (unsent rows only). Prices come from the menu now, so a price change
// shows before sending. Nothing for a browser that is not admitted.
export async function readBasket(cookieToken: string | undefined): Promise<BasketView | null> {
  // a paying group (settling, PR 5) may still read its list
  const member = await withTransaction((db) => resolveMember(db, cookieToken, { settling: "read" }));
  if (!member) return null;
  const { rows } = await pool.query<{
    id: string; version: number; menu_item_id: string; size_id: string; item_name: string; size_name: string;
    unit_price: number; quantity: number; note: string | null; to_go: boolean; guest_number: number; nickname: string | null;
    device_id: string; role: string; available: boolean;
  }>(
    `SELECT b.id, b.version, b.menu_item_id, b.size_id, coalesce(mi.name, '?') AS item_name,
            coalesce(sz.size_name, '?') AS size_name, coalesce(sz.price, 0) AS unit_price, b.quantity, b.note, b.to_go,
            d.guest_number, d.nickname, b.device_id, d.role,
            (mi.id IS NOT NULL AND sz.id IS NOT NULL AND coalesce(mi.is_available, true) AND NOT coalesce(mi.is_hidden, false) AND coalesce(mc.is_active, true)) AS available
       FROM public.basket_items b
       JOIN public.table_session_devices d ON d.id = b.device_id
       LEFT JOIN public.menu_items mi ON mi.id = b.menu_item_id
       LEFT JOIN public.menu_categories mc ON mc.id = mi.category_id
       LEFT JOIN public.menu_item_sizes sz ON sz.id = b.size_id AND sz.item_id = b.menu_item_id
      WHERE b.session_id = $1 AND b.consumed_by_submission_id IS NULL
      ORDER BY b.created_at, b.id`,
    [member.session.id],
  );
  // The same rates a send uses (its own bill's, not the restaurant's current ones, when the group's bill is running),
  // so the total shown here is the amount the bill grows by.
  const bill = await groupBill(pool, member.session);
  const rates = await ratesFor(pool, member.session.businessId, bill === "unknown" ? null : bill);
  const subtotal = rows.reduce((sum, r) => sum + Number(r.unit_price) * r.quantity, 0);
  const locked = member.session.status === "awaiting_staff";
  return {
    locked,
    rows: rows.map((r) => ({
      id: r.id,
      version: r.version,
      menuItemId: r.menu_item_id,
      sizeId: r.size_id,
      itemName: r.item_name,
      sizeName: r.size_name,
      unitPrice: Number(r.unit_price),
      quantity: r.quantity,
      note: r.note,
      ...(r.to_go ? { toGo: true as const } : {}),
      // left: that phone is no longer at the table (removed), so the screen says "Sonam (left the table)"
      addedBy: { guestNumber: r.guest_number, nickname: r.nickname, left: r.role !== "captain" && r.role !== "member" },
      mine: r.device_id === member.device.id,
      canEdit: r.device_id === member.device.id || member.device.role === "captain",
      available: r.available,
    })),
    subtotal,
    total: totalWithCharges(subtotal, rates.gst, rates.service),
    rates,
  };
}
