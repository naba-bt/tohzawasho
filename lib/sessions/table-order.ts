// Our order, as a member of the table sees it (plan 7.8, 8.2): what this party has sent, round by round,
// with where each line is and what the customer may still do about it. The services stay the authority
// (Undo, Cancel and Withdraw re-check everything under locks); the hints here only say which buttons to
// show, so the screen never offers a button that is certain to fail.
//
// Privacy: nothing is returned to a browser that is not an admitted member of a live session. Names
// come only from devices of THIS session, so a name cleared at a close never comes back through an old
// line, and staff never see this shape (it has names, the staff views never do).

import { pool } from "@/lib/db";
import { totalWithCharges } from "@/lib/sessions/basket";
import { deviceByToken, type Db } from "@/lib/sessions/service";

export type LineStatus = "waiting" | "sent" | "preparing" | "ready" | "served";

export type OrderLineView = {
  id: string;
  /** The menu dish it was, so a phone can show its picture; the dish may since have left the menu. */
  menuItemId: string;
  itemName: string;
  sizeName: string;
  quantity: number;
  note: string | null;
  unitPrice: number;
  subtotal: number;
  status: LineStatus;
  // null for a line added by a browser of an earlier session at this table (the same party, resumed);
  // left: that phone is no longer at the table (removed), so the screen says "Sonam (left the table)"
  addedBy: { guestNumber: number; nickname: string | null; left: boolean } | null;
  mine: boolean;
  canCancel: boolean;
};

export type RoundView = {
  id: string;
  sentAt: string;
  sentBy: { guestNumber: number; nickname: string | null; left: boolean } | null;
  mine: boolean;
  // "waiting_owner": held until the owner answers (the table's first order, or a large order)
  state: "waiting_owner" | "placed";
  waitingFor: "first_order" | "large_order" | null;
  canWithdraw: boolean;
  undoSecondsLeft: number | null;
  lines: OrderLineView[];
};

export type TableOrderView = {
  rounds: RoundView[];
  // Placed lines only (a line waiting for the owner is not on the bill yet); null before the table has an order.
  subtotal: number | null;
  total: number | null;
};

type SubmissionRow = {
  id: string;
  status: "held" | "accepted";
  created_at: string;
  actor_device_id: string;
  sender_guest: number | null;
  sender_name: string | null;
  sender_role: string | null;
  request_kind: string | null;
  undo_left: number | null;
};

const STATUS: Record<string, LineStatus> = { pending: "sent", preparing: "preparing", ready: "ready", served: "served" };

// The view is built from several reads (the session, the party, the rounds, the lines, the waiting rows).
// They run in one read-only snapshot so a change between them cannot show a line without its round or a
// total that does not match the lines. Nothing here writes or takes a lock.
export async function readTableOrder(cookieToken: string | undefined): Promise<TableOrderView | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const view = await readTableOrderIn(client, cookieToken);
    await client.query("COMMIT");
    return view;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function readTableOrderIn(db: Db, cookieToken: string | undefined): Promise<TableOrderView | null> {
  const device = await deviceByToken(db, cookieToken);
  if (!device || !device.session_id || device.blocked) return null;
  if (device.role !== "captain" && device.role !== "member") return null;
  const sessionId = device.session_id;
  const isCaptain = device.role === "captain";

  const live = await db.query<{ order_id: string | null; gst_rate: number | null; service_rate: number | null }>(
    `SELECT s.order_id, o.gst_rate::float8 AS gst_rate, o.service_charge_rate::float8 AS service_rate
       FROM public.table_sessions s LEFT JOIN public.orders o ON o.id = s.order_id
      WHERE s.id = $1 AND s.status <> 'closed' AND NOT public.table_session_expired(s)`,
    [sessionId],
  );
  if (!live.rows[0]) return null;

  // One party can span several sessions: when its table goes idle and the owner lets it continue, the new
  // session records which one it picked up. Those sends are all "ours". A different party the owner
  // continues an unpaid tab for starts a session of its own, so the tab's earlier lines are not shown.
  const party = await db.query<{ id: string }>(
    `WITH RECURSIVE party AS (
       SELECT id, resumed_from FROM public.table_sessions WHERE id = $1
       UNION ALL
       SELECT s.id, s.resumed_from FROM public.table_sessions s JOIN party p ON s.id = p.resumed_from
     )
     SELECT id FROM party`,
    [sessionId],
  );
  const sessionIds = party.rows.map((r) => r.id);

  const submissions = await db.query<SubmissionRow>(
    `SELECT s.id, s.status, s.created_at, s.actor_device_id, d.guest_number AS sender_guest, d.nickname AS sender_name, d.role AS sender_role,
            r.kind AS request_kind,
            CASE WHEN s.status = 'accepted' AND s.decided_at IS NOT NULL
                 THEN GREATEST(0, ceil(extract(epoch FROM s.decided_at + make_interval(secs => coalesce(bs.undo_seconds, 10)) - now())))::int
            END AS undo_left
       FROM public.order_submissions s
       LEFT JOIN public.table_session_devices d ON d.id = s.actor_device_id AND d.session_id = $2
       LEFT JOIN public.business_settings bs ON bs.business_id = s.business_id
       LEFT JOIN public.table_access_requests r ON r.submission_id = s.id AND r.status = 'pending'
      WHERE s.session_id = ANY($1) AND s.source = 'customer'
        AND (s.status = 'accepted' OR (s.status = 'held' AND r.id IS NOT NULL))
      ORDER BY s.created_at, s.id`,
    [sessionIds, sessionId],
  );
  const accepted = submissions.rows.filter((s) => s.status === "accepted").map((s) => s.id);
  const held = submissions.rows.filter((s) => s.status === "held").map((s) => s.id);

  const placed = await db.query<{
    id: string; submission_id: string; menu_item_id: string; item_name: string; size_name: string; quantity: number; note: string | null;
    unit_price: number; status: string; added_by_device_id: string | null; guest_number: number | null; nickname: string | null; role: string | null;
  }>(
    `SELECT i.id, i.submission_id, i.menu_item_id, i.item_name, i.size_name, i.quantity, i.note, i.unit_price::float8 AS unit_price,
            i.status, i.added_by_device_id, d.guest_number, d.nickname, d.role
       FROM public.order_items i
       LEFT JOIN public.table_session_devices d ON d.id = i.added_by_device_id AND d.session_id = $2
      WHERE i.submission_id = ANY($1) AND i.status NOT IN ('held','cancelled')
      ORDER BY i.seq`,
    [accepted, sessionId],
  );
  const waiting = await db.query<{
    id: string; submission_id: string; menu_item_id: string; item_name: string; size_name: string; quantity: number; note: string | null;
    unit_price: number; device_id: string; guest_number: number | null; nickname: string | null; role: string | null;
  }>(
    `SELECT b.id, b.consumed_by_submission_id AS submission_id, b.menu_item_id, coalesce(mi.name, '?') AS item_name,
            coalesce(sz.size_name, '?') AS size_name, b.quantity, b.note, coalesce(sz.price, 0)::float8 AS unit_price,
            b.device_id, d.guest_number, d.nickname, d.role
       FROM public.basket_items b
       LEFT JOIN public.menu_items mi ON mi.id = b.menu_item_id
       LEFT JOIN public.menu_item_sizes sz ON sz.id = b.size_id
       LEFT JOIN public.table_session_devices d ON d.id = b.device_id AND d.session_id = $2
      WHERE b.consumed_by_submission_id = ANY($1)
      ORDER BY b.created_at, b.id`,
    [held, sessionId],
  );

  // Someone no longer at the table keeps their name on their dishes, "(left the table)". When the same person is back
  // (removed, then let in again: a new record under a new guest number), their earlier dishes are shown as theirs, under
  // the person at the table now, not as a second "Sonam (left the table)". The same person is the same name in this
  // session, as on the owner's "Left the table" (readOwnerPeople).
  const atTable = await db.query<{ guest_number: number; nickname: string }>(
    `SELECT guest_number, nickname FROM public.table_session_devices
      WHERE session_id = $1 AND role IN ('captain','member') AND nickname IS NOT NULL`,
    [sessionId],
  );
  const backAtTable = new Map(atTable.rows.map((r) => [r.nickname, r.guest_number]));
  const person = (guest: number | null, name: string | null, role: string | null) => {
    if (guest === null) return null;
    if (role === "captain" || role === "member") return { guestNumber: guest, nickname: name, left: false };
    const back = name ? backAtTable.get(name) : undefined;
    return back !== undefined ? { guestNumber: back, nickname: name, left: false } : { guestNumber: guest, nickname: name, left: true };
  };
  const rounds: RoundView[] = submissions.rows.map((s) => {
    const mine = s.actor_device_id === device.id;
    const lines: OrderLineView[] =
      s.status === "accepted"
        ? placed.rows
            .filter((l) => l.submission_id === s.id)
            .map((l) => {
              const lineMine = l.added_by_device_id === device.id;
              return {
                id: l.id,
                menuItemId: l.menu_item_id,
                itemName: l.item_name,
                sizeName: l.size_name,
                quantity: l.quantity,
                note: l.note,
                unitPrice: l.unit_price,
                subtotal: l.unit_price * l.quantity,
                status: STATUS[l.status] ?? "sent",
                addedBy: person(l.guest_number, l.nickname, l.role),
                mine: lineMine,
                canCancel: l.status === "pending" && (lineMine || isCaptain),
              };
            })
        : waiting.rows
            .filter((l) => l.submission_id === s.id)
            .map((l) => ({
              id: l.id,
              menuItemId: l.menu_item_id,
              itemName: l.item_name,
              sizeName: l.size_name,
              quantity: l.quantity,
              note: l.note,
              unitPrice: l.unit_price,
              subtotal: l.unit_price * l.quantity,
              status: "waiting" as const,
              addedBy: person(l.guest_number, l.nickname, l.role),
              mine: l.device_id === device.id,
              canCancel: false,
            }));
    const mayUndo = mine || isCaptain;
    const noneStarted = lines.length > 0 && lines.every((l) => l.status === "sent");
    return {
      id: s.id,
      sentAt: s.created_at,
      sentBy: person(s.sender_guest, s.sender_name, s.sender_role),
      mine,
      state: s.status === "held" ? "waiting_owner" : "placed",
      waitingFor: s.status === "held" ? (s.request_kind === "large_order" ? "large_order" : "first_order") : null,
      canWithdraw: s.status === "held" && s.request_kind === "large_order" && mayUndo,
      undoSecondsLeft: mayUndo && noneStarted && s.undo_left ? s.undo_left : null,
      lines,
    };
  });

  const order = live.rows[0];
  const subtotal = order.order_id
    ? rounds.flatMap((r) => r.lines).filter((l) => l.status !== "waiting").reduce((sum, l) => sum + l.subtotal, 0)
    : null;
  return {
    rounds,
    subtotal,
    total: subtotal === null ? null : totalWithCharges(subtotal, order.gst_rate ?? 0, order.service_rate ?? 0),
  };
}
