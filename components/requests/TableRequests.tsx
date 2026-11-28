"use client";

// The owner's Requests view (plan 14.5): what customers at the tables are asking, and the tables that are
// ordering. A first order, a large order, a party asking to continue its tab and a join the captain left
// unanswered each get a card with one clear answer. No card has a name: a guest is a number, an order is its
// dishes and total. The screen only shows and asks; every rule is checked again on the server, and a
// refusal (the total changed, someone else answered first) is shown in plain words and the board reloads.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { cn } from "@/lib/utils";
import WriteOffDialog from "./WriteOffDialog";
import {
  answerFirstOrder,
  answerJoin,
  answerLargeOrder,
  answerResume,
  closeTable,
  nobodyAtThisTable,
  removeGuest,
  unblockPhones,
  type SessionActionResult,
  type SessionBoard,
  type getSessionBoard,
} from "@/lib/actions/session/actions";
import { setOrderingPaused } from "@/lib/actions/settings/actions";
import { CANT_REFRESH, noteIfStale } from "@/lib/client/stale-build";
import { answerOrder, readStaff } from "@/lib/client/staff-read";
import { useAlarm } from "@/lib/hooks/useAlarm";
import type { AlarmItem } from "@/lib/utils/alarm";
import { groupLines, receiptLineKey } from "@/lib/utils/group-lines";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import { playNewOrderSound, playRequestSound, primeAudioContext } from "@/lib/utils/notification-sound";
import { formatElapsed } from "@/lib/utils/ticket-age";
import { money } from "@/lib/utils/write-off";
import type { StaffSession } from "@/lib/sessions/service";
import { blockedLeftText, endsIn, pendingCount } from "./helpers";

const REFRESH_MS = 15_000;
// How long the Undo after a decline stays on screen. The server's window is 5 to 15 seconds (the restaurant's
// undo setting); a tap after it is refused in plain words, so being a little long is harmless.
const UNDO_TOAST_MS = 8_000;

type Line = { item_name: string; size_name: string; quantity: number; unit_price: number };

export type RequestsState = { count: number; visible: boolean };

const ALARM_SOUNDS = { order: playNewOrderSound, request: playRequestSound };

type Confirm = { title: string; description: string; label: string; run: () => Promise<void> } | null;

export default function TableRequests({
  businessId,
  active,
  column = false,
  onState,
}: {
  businessId: string | null;
  /** Whether this view is the one on screen. It stays mounted while hidden so the count and the sound keep working. */
  active: boolean;
  /**
   * The slim form for the Orders page's side column: only what needs an answer, one card wide. The other parts
   * (the pause switch, the tables ordering, the blocked phones) stay in the full view.
   */
  column?: boolean;
  onState?: (state: RequestsState) => void;
}) {
  const [board, setBoard] = useState<SessionBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  // The table whose bill the owner is about to cancel and write off (the dialog shows the amount and asks why)
  const [writeOff, setWriteOff] = useState<StaffSession | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const seen = useRef<Set<string> | null>(null);
  // Only the newest answer may change the screen: an answer's reload and a stream's reload can overlap, and
  // the older one finishing last would bring back a request that was just answered, and ring for it.
  const answers = useRef(answerOrder());
  // Customer ordering is off and nothing is live: there is nothing to poll for until the owner turns it on
  // (the tab appears on the next visit or when the window regains focus).
  const idle = useRef(false);

  const refresh = useCallback(async () => {
    const mine = answers.current.issue();
    // A plain fetch, not a Server Action: a refresh that hangs must not hold the owner's other taps behind it (#128).
    const called = await readStaff<Awaited<ReturnType<typeof getSessionBoard>>>("/api/staff/session-board");
    // The server could not be reached: keep what is shown and try again at the next poll. A dropped connection is
    // told by the ConnectionBanner; a request that never answered is not, so that one is said here.
    if (!called.ok) {
      if (called.reason === "timeout" && answers.current.settle(mine, false)) setError(CANT_REFRESH);
      return;
    }
    if (!answers.current.settle(mine, true)) return;
    const result = called.value;
    if (!result.success) {
      setError(result.error);
      return;
    }
    setError(null);
    setBoard(result.data);
    idle.current = !result.data.orderingEnabled && pendingCount(result.data) === 0 && result.data.sessions.length === 0;
    // Ring once for a request that was not on the board before; the first load only fills the set.
    const ids = new Set([
      ...result.data.firstOrders.map((c) => c.request_id),
      ...result.data.largeOrders.map((c) => c.request_id),
      ...result.data.resumes.map((c) => c.request_id),
      ...result.data.joins.map((c) => c.request_id),
    ]);
    if (seen.current) {
      if ([...ids].some((id) => !seen.current!.has(id))) playRequestSound();
    }
    seen.current = ids;
  }, []);

  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const poll = setInterval(() => {
      if (!idle.current) refresh();
    }, REFRESH_MS);
    const clock = setInterval(() => setNow(Date.now()), 20_000);
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearTimeout(first);
      clearInterval(poll);
      clearInterval(clock);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  useOrderRealtime({ businessId, onSessions: refresh });

  // A request rings again every 60 seconds until the owner taps its card (or answers it), at most 3 more times;
  // after that only the badge stays, so a flood cannot keep the phone ringing (plan 7.5).
  const waiting = useMemo((): AlarmItem[] => {
    if (!board) return [];
    const requests = [...board.firstOrders, ...board.largeOrders, ...board.resumes, ...board.joins];
    return requests.map((c): AlarmItem => ({ id: c.request_id, kind: "request" }));
  }, [board]);
  const alarm = useAlarm(waiting, ALARM_SOUNDS);
  const unacknowledged = useMemo(() => new Set(alarm.unacknowledged.map((i) => i.id)), [alarm.unacknowledged]);
  useEffect(() => {
    // Back online: read what was missed (the focus refresh above covers a phone woken from sleep).
    window.addEventListener("online", refresh);
    return () => window.removeEventListener("online", refresh);
  }, [refresh]);

  const count = pendingCount(board);
  const visible = board !== null && (board.orderingEnabled || count > 0 || board.sessions.length > 0 || board.blockedTables.length > 0);
  useEffect(() => {
    onState?.({ count, visible });
  }, [count, visible, onState]);

  // One answer: lock the card's buttons, ask the server, say what happened, and load the board again either way.
  // `done` is the message for a success, or a function that says it its own way.
  const answer = async <T,>(id: string, ask: () => Promise<SessionActionResult<T>>, done: string | (() => void)) => {
    primeAudioContext();
    setBusy(id);
    try {
      const result = await ask();
      if (!result.success) toast.error(result.error);
      else if (typeof done === "string") toast.success(done);
      else done();
    } catch (error) {
      // An old build is told by the update banner; anything else is told here.
      if (!noteIfStale(error)) toast.error("Something went wrong. Try again.");
    } finally {
      setBusy(null);
      refresh();
    }
  };

  // A first order is declined with one tap, so a mistaken tap is taken back here, for the few seconds the
  // server allows. The table's phone gets its question back as if nothing happened.
  const declinedFirstOrder = (requestId: string, tableNumber: string) =>
    toast(
      (t) => (
        <span className="flex items-center gap-3">
          <span>Table {tableNumber}: order declined</span>
          <button
            className="rounded bg-gray-900 px-3 py-1 text-sm font-semibold text-white"
            onClick={() => {
              toast.dismiss(t.id);
              void answer(requestId, () => answerFirstOrder({ requestId, decision: "undo_decline" }), `Table ${tableNumber}: decline taken back`);
            }}
          >
            Undo
          </button>
        </span>
      ),
      { duration: UNDO_TOAST_MS },
    );

  const sorted = useMemo(() => {
    if (!board) return [];
    return [
      ...board.firstOrders.map((card) => ({ kind: "first" as const, at: card.asked_at, card })),
      ...board.largeOrders.map((card) => ({ kind: "large" as const, at: card.asked_at, card })),
      ...board.resumes.map((card) => ({ kind: "resume" as const, at: card.asked_at, card })),
      ...board.joins.map((card) => ({ kind: "join" as const, at: card.asked_at, card })),
    ].sort((a, b) => a.at.localeCompare(b.at));
  }, [board]);

  if (!active) return null;
  // The column is only there when customers can order from their phones; otherwise there is nothing to answer.
  if (column && !visible) return null;

  return (
    <div className={column ? "space-y-3" : "space-y-6 p-3 sm:p-4"}>
      {error && (
        <p role="alert" className="rounded bg-copper-100 px-3 py-1 text-sm text-primary-ink">
          {error}
        </p>
      )}

      {!column && board?.orderingEnabled && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm ${
            board.orderingPaused ? "border-copper-200 bg-copper-50" : "bg-white"
          }`}
        >
          <span className="font-medium">
            {board.orderingPaused
              ? "Ordering from phones is paused. Guests can only look at the menu."
              : "Ordering from phones is on."}
          </span>
          <button
            disabled={busy === "pause"}
            onClick={() =>
              void answer(
                "pause",
                async () => {
                  const result = await setOrderingPaused(!board.orderingPaused);
                  return result.success
                    ? { success: true as const, data: {} }
                    : { success: false as const, error: result.error ?? "Failed to save" };
                },
                board.orderingPaused ? "Ordering from phones is back on" : "Ordering from phones is paused",
              )
            }
            className={`h-12 shrink-0 rounded-lg px-4 text-sm font-semibold disabled:opacity-40 ${
              board.orderingPaused ? "bg-primary-strong text-white active:bg-copper-800" : "border text-gray-700"
            }`}
          >
            {board.orderingPaused ? "Resume ordering" : "Pause ordering"}
          </button>
        </div>
      )}

      <section
        aria-label="Needs your answer"
        // Below 1280px the column is not beside the tables, so an empty box would only push them down.
        className={column ? cn("rounded-xl border bg-background p-3", sorted.length === 0 && "max-xl:hidden") : undefined}
      >
        <h2 className={column ? "mb-2 flex items-center gap-2 text-base font-semibold" : "mb-2 text-lg font-semibold"}>
          Needs your answer
          {column && sorted.length > 0 && (
            <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">{sorted.length}</span>
          )}
        </h2>
        {board && sorted.length === 0 && (
          <p className={column ? "py-4 text-center text-sm text-gray-400" : "py-8 text-center text-gray-400"}>
            Nothing is waiting for you
          </p>
        )}
        <div className={column ? "grid gap-3" : "grid gap-3 sm:grid-cols-2 lg:grid-cols-3"}>
          {sorted.map((item) => {
            if (item.kind === "first") {
              const card = item.card;
              const hasTab = card.unpaid_tab_total !== null;
              return (
                <Card key={card.request_id} id={card.request_id} fresh={unacknowledged.has(card.request_id)} onTap={alarm.acknowledge} title={`Table ${card.table_number}`} tag="First order" age={card.asked_at} ends={card.expires_at} now={now}>
                  <Lines lines={card.lines} />
                  {hasTab ? (
                    <>
                      <p className="mb-2 rounded bg-copper-50 px-2 py-1.5 text-sm text-primary-ink">
                        This table has an unpaid tab of {money(card.unpaid_tab_total!)}. Choose what happens to it.
                      </p>
                      <Buttons>
                        <Primary
                          disabled={busy === card.request_id}
                          onClick={() =>
                            answer(
                              card.request_id,
                              () => answerFirstOrder({ requestId: card.request_id, decision: "accept", expectedTotal: card.total_if_continued ?? card.total, unpaidTab: "continue" }),
                              `Table ${card.table_number}: added to the tab`,
                            )
                          }
                        >
                          Add to that tab · {money(card.total_if_continued ?? card.total)}
                        </Primary>
                        <Secondary
                          disabled={busy === card.request_id}
                          onClick={() =>
                            setConfirm({
                              title: `Write off the unpaid tab at Table ${card.table_number}?`,
                              description: `The ${money(card.unpaid_tab_total!)} tab is cleared as a loss and this order starts a new tab. This cannot be undone.`,
                              label: "Write off and accept",
                              run: () =>
                                answer(
                                  card.request_id,
                                  () => answerFirstOrder({ requestId: card.request_id, decision: "accept", expectedTotal: card.total, unpaidTab: "write_off" }),
                                  `Table ${card.table_number}: accepted on a new tab`,
                                ),
                            })
                          }
                        >
                          Write it off · {money(card.total)}
                        </Secondary>
                      </Buttons>
                    </>
                  ) : (
                    <Buttons>
                      <Primary
                        disabled={busy === card.request_id}
                        onClick={() =>
                          answer(card.request_id, () => answerFirstOrder({ requestId: card.request_id, decision: "accept", expectedTotal: card.total }), `Table ${card.table_number}: order accepted`)
                        }
                      >
                        Accept · {money(card.total)}
                      </Primary>
                    </Buttons>
                  )}
                  <Decline
                    disabled={busy === card.request_id}
                    onClick={() => answer(card.request_id, () => answerFirstOrder({ requestId: card.request_id, decision: "decline" }), () => declinedFirstOrder(card.request_id, card.table_number))}
                  />
                </Card>
              );
            }
            if (item.kind === "large") {
              const card = item.card;
              return (
                <Card key={card.request_id} id={card.request_id} fresh={unacknowledged.has(card.request_id)} onTap={alarm.acknowledge} title={`Table ${card.table_number}`} tag="Large order" age={card.asked_at} ends={card.expires_at} now={now}>
                  <Lines lines={card.lines} />
                  <Buttons>
                    <Primary
                      disabled={busy === card.request_id}
                      onClick={() => answer(card.request_id, () => answerLargeOrder({ requestId: card.request_id, decision: "accept", expectedTotal: card.total }), `Table ${card.table_number}: order accepted`)}
                    >
                      Accept · {money(card.total)}
                    </Primary>
                  </Buttons>
                  <Decline
                    disabled={busy === card.request_id}
                    hint="The table gets the dishes back to split the order."
                    onClick={() => answer(card.request_id, () => answerLargeOrder({ requestId: card.request_id, decision: "decline" }), `Table ${card.table_number}: order declined`)}
                  />
                </Card>
              );
            }
            if (item.kind === "resume") {
              const card = item.card;
              return (
                <Card key={card.request_id} id={card.request_id} fresh={unacknowledged.has(card.request_id)} onTap={alarm.acknowledge} title={`Table ${card.table_number}`} tag="Continue the tab" age={card.asked_at} ends={card.expires_at} now={now}>
                  <p className="mb-1 text-sm text-gray-600">The party that went quiet {formatElapsed(now - new Date(card.idle_since).getTime())} ago is back and wants to carry on with its tab.</p>
                  <Lines lines={card.lines} />
                  <p className="mb-2 text-sm font-medium">Tab so far {money(card.tab_total)}</p>
                  <Buttons>
                    <Primary
                      disabled={busy === card.request_id}
                      onClick={() => answer(card.request_id, () => answerResume({ requestId: card.request_id, decision: "accept", expectedTotal: card.tab_total }), `Table ${card.table_number}: tab continued`)}
                    >
                      Let them continue
                    </Primary>
                  </Buttons>
                  <Decline
                    disabled={busy === card.request_id}
                    onClick={() => answer(card.request_id, () => answerResume({ requestId: card.request_id, decision: "decline" }), `Table ${card.table_number}: request declined`)}
                  />
                </Card>
              );
            }
            const card = item.card;
            return (
              <Card key={card.request_id} id={card.request_id} fresh={unacknowledged.has(card.request_id)} onTap={alarm.acknowledge} title={`Table ${card.table_number}`} tag="Wants to join" age={card.asked_at} ends={card.expires_at} now={now}>
                <p className="mb-2 text-sm text-gray-600">Guest {card.guest_number} asked to join and the person ordering has not answered.</p>
                <Buttons>
                  <Primary
                    disabled={busy === card.request_id}
                    onClick={() => answer(card.request_id, () => answerJoin({ requestId: card.request_id, decision: "allow" }), `Table ${card.table_number}: guest ${card.guest_number} allowed`)}
                  >
                    Allow
                  </Primary>
                  <Secondary
                    disabled={busy === card.request_id}
                    onClick={() =>
                      setConfirm({
                        title: `Give Table ${card.table_number} to guest ${card.guest_number}?`,
                        description: "This phone takes over ordering for the table. Use it when the person who started it has left.",
                        label: "Give the table",
                        run: () => answer(card.request_id, () => answerJoin({ requestId: card.request_id, decision: "give_table" }), `Table ${card.table_number}: handed to guest ${card.guest_number}`),
                      })
                    }
                  >
                    Give the table
                  </Secondary>
                </Buttons>
                <Decline
                  disabled={busy === card.request_id}
                  onClick={() => answer(card.request_id, () => answerJoin({ requestId: card.request_id, decision: "decline" }), `Table ${card.table_number}: guest ${card.guest_number} declined`)}
                />
              </Card>
            );
          })}
        </div>
      </section>

      {!column && (
      <>
      <section aria-label="Tables ordering">
        <h2 className="mb-2 text-lg font-semibold">Tables ordering</h2>
        {board && board.sessions.length === 0 && <p className="py-4 text-center text-gray-400">No table is ordering from their phones</p>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {board?.sessions.map((s) => (
            <article key={s.session_id} className="rounded-lg border bg-white p-3 shadow-sm">
              <header className="mb-2 flex items-baseline justify-between">
                <span className="text-lg font-bold">Table {s.table_number}</span>
                <span className={`text-sm font-medium ${s.status === "open" ? "text-copper-900" : "text-primary-ink"}`}>
                  {s.status === "open" ? "Ordering" : "Waiting for you"}
                </span>
              </header>
              <ul className="mb-2 divide-y">
                {s.guest_numbers.map((n) => (
                  <li key={n} className="flex items-center justify-between py-1.5 text-sm">
                    <span>
                      Guest {n}
                      {n === s.captain_guest_number && <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-500">holds the table</span>}
                    </span>
                    {n !== s.captain_guest_number && (
                      <button
                        className="text-sm text-red-600 underline disabled:opacity-40"
                        disabled={busy === s.session_id}
                        onClick={() =>
                          setConfirm({
                            title: `Remove guest ${n} from Table ${s.table_number}?`,
                            description: "That phone can no longer order or see the table, and cannot ask to join again.",
                            label: "Remove",
                            run: () => answer(s.session_id, () => removeGuest({ sessionId: s.session_id, guestNumber: n }), `Guest ${n} removed`),
                          })
                        }
                      >
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                {s.can_check_nobody && (
                  <Secondary
                    disabled={busy === s.session_id}
                    onClick={() =>
                      setConfirm({
                        title: `Nobody at Table ${s.table_number}?`,
                        description: "The order that was just accepted is cancelled, the table is closed and that phone is blocked for a day. Use it when no one is there.",
                        label: "Nobody is here",
                        run: () => answer(s.session_id, () => nobodyAtThisTable({ tableId: s.table_id }), `Table ${s.table_number}: order taken back`),
                      })
                    }
                  >
                    Nobody here?
                  </Secondary>
                )}
                <Secondary
                  disabled={busy === s.session_id}
                  onClick={() =>
                    setConfirm({
                      title: `Close Table ${s.table_number}?`,
                      description: "The phones at this table are signed out of it. The bill is not changed; take payment as usual.",
                      label: "Close the table",
                      run: () => answer(s.session_id, () => closeTable({ tableId: s.table_id }), `Table ${s.table_number} closed`),
                    })
                  }
                >
                  Close
                </Secondary>
                <Secondary disabled={busy === s.session_id} onClick={() => setWriteOff(s)}>
                  Cancel and write off unpaid bill
                </Secondary>
              </div>
            </article>
          ))}
        </div>
      </section>

      {board && board.blockedTables.length > 0 && (
        <section aria-label="Blocked phones">
          <h2 className="mb-2 text-lg font-semibold">Blocked phones</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {board.blockedTables.map((b) => (
              <article key={b.table_id} className="rounded-lg border bg-white p-3 shadow-sm">
                <header className="mb-1">
                  <span className="text-lg font-bold">Table {b.table_number}</span>
                </header>
                <p className="mb-2 text-sm text-gray-600">
                  A phone here cannot order for another {blockedLeftText(b.blocked_until, now)}. The guest sees &ldquo;We could not
                  add you to this table&rdquo;.
                </p>
                <Secondary
                  disabled={busy === b.table_id}
                  onClick={() =>
                    setConfirm({
                      title: `Let the phone back in at Table ${b.table_number}?`,
                      description: "That phone can order from this table again. Use it when the block was a mistake or the guest is really there. Nothing else at the table changes.",
                      label: "Let it back in",
                      run: () => answer(b.table_id, () => unblockPhones({ tableId: b.table_id }), `Table ${b.table_number}: phone let back in`),
                    })
                  }
                >
                  Let it back in
                </Secondary>
              </article>
            ))}
          </div>
        </section>
      )}
      </>
      )}

      {writeOff && (
        <WriteOffDialog
          tableNumber={writeOff.table_number}
          tab={writeOff.tab}
          onCancel={() => setWriteOff(null)}
          onConfirm={(note) => {
            const s = writeOff;
            setWriteOff(null);
            // What is sent is the bill the dialog showed: its amount, the bill itself and its table session. The
            // server refuses if any is different by now, so a late or repeated tap cannot hit another party's bill.
            void answer(
              s.session_id,
              () => closeTable({ tableId: s.table_id, reset: true, note, expectedTotal: s.tab.total, expectedOrderId: s.tab.orderId, expectedSessionId: s.session_id }),
              `Table ${s.table_number}: bill written off`,
            );
          }}
        />
      )}

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.title ?? ""}
        description={confirm?.description}
        confirmLabel={confirm?.label}
        destructive
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const run = confirm?.run;
          setConfirm(null);
          void run?.();
        }}
      />
    </div>
  );
}

function Card({
  id,
  fresh,
  onTap,
  title,
  tag,
  age,
  ends,
  now,
  children,
}: {
  id: string;
  /** Not tapped yet: its alarm is still repeating. */
  fresh: boolean;
  onTap: (id: string) => void;
  title: string;
  tag: string;
  age: string;
  ends: string;
  now: number;
  children: React.ReactNode;
}) {
  return (
    <article
      onClick={() => onTap(id)}
      className={`rounded-lg border bg-white p-3 shadow-sm ${fresh ? "border-primary/60 ring-1 ring-primary/30" : ""}`}
    >
      <header className="mb-2 flex items-baseline justify-between gap-2">
        <span className="text-lg font-bold">{title}</span>
        <span className="rounded bg-copper-100 px-2 py-0.5 text-xs font-medium text-copper-800">{tag}</span>
      </header>
      <p className="mb-2 text-xs text-gray-500">
        Asked {formatElapsed(now - new Date(age).getTime())} ago · {endsIn(ends, now)}
      </p>
      {children}
    </article>
  );
}

// The same dish at the same price is one row with a count, however many guests added it (like the receipt).
function Lines({ lines }: { lines: Line[] }) {
  return (
    <ul className="mb-2 divide-y">
      {groupLines(lines, receiptLineKey).map(({ line: l, quantity }, i) => (
        <li key={i} className="flex justify-between gap-2 py-1.5 text-sm">
          <span>
            {quantity} × {l.item_name}
            {l.size_name !== "Regular" && <span className="text-gray-500"> ({l.size_name})</span>}
          </span>
          <span className="tabular-nums text-gray-600">{money(l.unit_price * quantity)}</span>
        </li>
      ))}
    </ul>
  );
}

const Buttons = ({ children }: { children: React.ReactNode }) => <div className="mb-2 flex flex-col gap-2">{children}</div>;

function Primary({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...rest} className="h-12 w-full rounded-lg bg-primary-strong px-3 font-semibold text-white active:bg-copper-800 disabled:opacity-40">
      {children}
    </button>
  );
}

function Secondary({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...rest} className="min-h-10 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-800 active:bg-gray-100 disabled:opacity-40">
      {children}
    </button>
  );
}

function Decline({ hint, ...rest }: { hint?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <div>
      <button {...rest} className="w-full rounded-lg py-2 text-sm font-medium text-red-600 underline disabled:opacity-40">
        Decline
      </button>
      {hint && <p className="text-center text-xs text-gray-400">{hint}</p>}
    </div>
  );
}
