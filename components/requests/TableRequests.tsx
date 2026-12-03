"use client";

// The owner's Requests view (plan 14.5): what customers at the tables are asking, and the tables that are
// ordering. A first order, a large order, a party asking to continue its tab and a join the captain left
// unanswered each get a card with one clear answer. The owner (only) sees who is at each table: names, who holds the
// table and when each came in (plan next-party 3.7), from the board's `people`, and only names the guests gave on the
// screen that says the restaurant sees them; anyone else is "Guest 2". Names never go into a toast. The screen only
// shows and asks; every rule is checked again on the server, and a refusal (the total changed, someone else answered
// first) is shown in plain words and the board reloads.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ChevronDown } from "lucide-react";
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
import { groupLines, receiptLineKey } from "@/lib/utils/group-lines";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import { primeAudioContext } from "@/lib/utils/notification-sound";
import { useStaffAlerts } from "@/components/staff/StaffAlerts";
import { formatElapsed } from "@/lib/utils/ticket-age";
import { money } from "@/lib/utils/write-off";
import type { StaffSession } from "@/lib/sessions/service";
import { askedAgo, blockedLeftText, endsIn, guestLabel, guestLines, leftLines, pendingCount, waitingLines } from "./helpers";

const REFRESH_MS = 15_000;

type Line = { item_name: string; size_name: string; quantity: number; unit_price: number };

export type RequestsState = { count: number; visible: boolean };

// Every Decline asks first (plan next-party 3.5): a mistaken tap costs nothing, so there is no Undo to race against.
type Confirm = { title: string; description: string; label: string; cancel?: string; run: () => Promise<void> } | null;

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
  // Below 1280px the requests are not in a column beside the tables: they are one banner that opens in place.
  const [expanded, setExpanded] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  // The table whose bill the owner is about to cancel and write off (the dialog shows the amount and asks why)
  const [writeOff, setWriteOff] = useState<StaffSession | null>(null);
  const [now, setNow] = useState(() => Date.now());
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

  useOrderRealtime({ businessId, onSessions: refresh, onResync: refresh });

  // The ringing (once when a request arrives, again every 60 seconds until its card is tapped or it is answered) is the
  // staff app's alert centre's, so it works on every page; a card here is highlighted until it is tapped.
  const { unacknowledged, acknowledge } = useStaffAlerts();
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

  // Who sent a request and who holds its table, when the owner may see their names (null otherwise).
  const asking = (requestId: string) => board?.people?.requests[requestId];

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
        className={
          column
            ? cn(
                "rounded-xl border bg-background",
                sorted.length === 0 && "max-xl:hidden",
                sorted.length > 0 && "max-xl:border-primary/40 max-xl:bg-primary/5",
              )
            : undefined
        }
      >
        {column ? (
          <h2 className="text-base font-semibold">
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left max-xl:min-h-11 xl:pointer-events-none"
            >
              Needs your answer
              {sorted.length > 0 && (
                <span className="rounded-full bg-primary-strong px-2 py-0.5 text-xs font-semibold text-white">{sorted.length}</span>
              )}
              <span className="ml-auto text-xs font-normal text-muted-foreground xl:hidden">{expanded ? "Hide" : "Show"}</span>
              <ChevronDown className={cn("size-4 text-muted-foreground transition-transform xl:hidden", expanded && "rotate-180")} aria-hidden="true" />
            </button>
          </h2>
        ) : (
          <h2 className="mb-2 text-lg font-semibold">Needs your answer</h2>
        )}
        {board && sorted.length === 0 && (
          <p className={column ? "px-3 pb-4 pt-1 text-center text-sm text-muted-foreground" : "py-8 text-center text-gray-400"}>
            Nothing is waiting for you
          </p>
        )}
        <div className={column ? cn("grid gap-3 px-3 pb-3 max-xl:sm:grid-cols-2", !expanded && "max-xl:hidden") : "grid gap-3 sm:grid-cols-2 lg:grid-cols-3"}>
          {sorted.map((item) => {
            if (item.kind === "first") {
              const card = item.card;
              const hasTab = card.unpaid_tab_total !== null;
              return (
                <Card key={card.request_id} id={card.request_id} fresh={unacknowledged.has(card.request_id)} onTap={acknowledge} title={`Table ${card.table_number}`} tag="First order" age={card.asked_at} ends={card.expires_at} now={now}>
                  <FromGroup who={asking(card.request_id)} />
                  <Lines lines={card.lines} />
                  {hasTab ? (
                    <>
                      <p className="w-full rounded-md bg-copper-50 px-2 py-1.5 text-sm text-primary-ink">
                        This table has an unpaid bill of {money(card.unpaid_tab_total!)}. Choose where this order goes.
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
                          Add to that bill · +{money(card.total_if_continued ?? card.total)}
                        </Primary>
                        <Secondary
                          disabled={busy === card.request_id}
                          onClick={() =>
                            setConfirm({
                              title: `Write off the unpaid bill at Table ${card.table_number}?`,
                              description: `The ${money(card.unpaid_tab_total!)} bill is cleared as a loss and this order starts a new bill. This cannot be undone.`,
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
                          Write it off, new bill · {money(card.total)}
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
                    onClick={() =>
                      setConfirm({
                        title: `Decline Table ${card.table_number}'s order?`,
                        description: "The guests get their list back and can send it again.",
                        label: "Decline",
                        cancel: "Keep it",
                        run: () => answer(card.request_id, () => answerFirstOrder({ requestId: card.request_id, decision: "decline" }), `Table ${card.table_number}: order declined`),
                      })
                    }
                  />
                </Card>
              );
            }
            if (item.kind === "large") {
              const card = item.card;
              return (
                <Card key={card.request_id} id={card.request_id} fresh={unacknowledged.has(card.request_id)} onTap={acknowledge} title={`Table ${card.table_number}`} tag="Large order" age={card.asked_at} ends={card.expires_at} now={now}>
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
                    onClick={() =>
                      setConfirm({
                        title: `Decline this order from Table ${card.table_number}?`,
                        description: "The table gets the dishes back to split the order.",
                        label: "Decline",
                        cancel: "Keep it",
                        run: () => answer(card.request_id, () => answerLargeOrder({ requestId: card.request_id, decision: "decline" }), `Table ${card.table_number}: order declined`),
                      })
                    }
                  />
                </Card>
              );
            }
            if (item.kind === "resume") {
              const card = item.card;
              return (
                <Card key={card.request_id} id={card.request_id} fresh={unacknowledged.has(card.request_id)} onTap={acknowledge} title={`Table ${card.table_number}`} tag="Continue the tab" age={card.asked_at} ends={card.expires_at} now={now}>
                  <p className="w-full text-sm text-muted-foreground">The party that went quiet {formatElapsed(now - new Date(card.idle_since).getTime())} ago is back and wants to carry on with its tab.</p>
                  <Lines lines={card.lines} />
                  <p className="w-full text-sm font-medium">Tab so far {money(card.tab_total)}</p>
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
                    onClick={() =>
                      setConfirm({
                        title: `Say no to the group at Table ${card.table_number}?`,
                        description: "Their earlier bill stays unpaid. They can start a new order.",
                        label: "Say no",
                        cancel: "Keep it",
                        run: () => answer(card.request_id, () => answerResume({ requestId: card.request_id, decision: "decline" }), `Table ${card.table_number}: request declined`),
                      })
                    }
                  />
                </Card>
              );
            }
            const card = item.card;
            return (
              <Card key={card.request_id} id={card.request_id} fresh={unacknowledged.has(card.request_id)} onTap={acknowledge} title={`Table ${card.table_number}`} tag="Wants to join" age={card.asked_at} ends={card.expires_at} now={now}>
                <JoinAsk who={asking(card.request_id)} guestNumber={card.guest_number} />
                <Buttons>
                  <Primary
                    disabled={busy === card.request_id}
                    onClick={() => answer(card.request_id, () => answerJoin({ requestId: card.request_id, decision: "allow" }), `Table ${card.table_number}: guest ${card.guest_number} allowed`)}
                  >
                    Allow
                  </Primary>
                </Buttons>
                <Decline
                  disabled={busy === card.request_id}
                  onClick={() =>
                    setConfirm({
                      title: `Say no to ${asking(card.request_id)?.name ?? `guest ${card.guest_number}`} at Table ${card.table_number}?`,
                      description: "They are told and can ask again.",
                      label: "Say no",
                      cancel: "Keep it",
                      run: () => answer(card.request_id, () => answerJoin({ requestId: card.request_id, decision: "decline" }), `Table ${card.table_number}: guest ${card.guest_number} declined`),
                    })
                  }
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
                {(board?.people?.sessions[s.session_id]?.guests ?? s.guest_numbers.map((n) => ({
                  guest_number: n,
                  name: null,
                  is_captain: n === s.captain_guest_number,
                  joined_at: null,
                  started_order: false,
                }))).map((g) => {
                  const { title, detail, earlier } = guestLines(g, now);
                  return (
                    <li key={g.guest_number} className="flex items-center justify-between gap-3 py-1.5">
                      <div className="min-w-0">
                        <p className="flex min-w-0 items-center gap-2 text-sm">
                          <span className="truncate font-medium text-gray-900" title={title}>
                            {title}
                          </span>
                          {g.is_captain && <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-500">Captain</span>}
                        </p>
                        {detail && <p className="text-xs text-gray-500">{detail}</p>}
                        {earlier && <p className="text-xs text-gray-500">{earlier}</p>}
                      </div>
                      {!g.is_captain && (
                        <button
                          // a text link, with a tap area a thumb can hit (40px) on a phone
                          className="-mr-2 inline-flex min-h-10 shrink-0 items-center px-2 text-sm text-red-600 underline disabled:opacity-40"
                          disabled={busy === s.session_id}
                          onClick={() =>
                            setConfirm({
                              title: `Remove ${guestLabel(g.name, g.guest_number)} from Table ${s.table_number}?`,
                              description: "That phone can no longer order at this table. They are told, and can ask to join again.",
                              label: "Remove",
                              run: () =>
                                answer(s.session_id, () => removeGuest({ sessionId: s.session_id, guestNumber: g.guest_number }), `Guest ${g.guest_number} removed`),
                            })
                          }
                        >
                          Remove
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {/* Who is waiting, and who was removed (their dishes are still on the bill, so the owner still sees who
                  they were): laid out like the guests above, a small label, then each name with a small grey line */}
              <PeopleSection
                label="Waiting to join"
                people={(board?.people?.sessions[s.session_id]?.waiting ?? []).map((w) => ({ key: w.guest_number, ...waitingLines(w, now) }))}
              />
              <PeopleSection
                label="Left the table"
                muted
                people={(board?.people?.sessions[s.session_id]?.left ?? []).map((l) => ({ key: l.guest_number, ...leftLines(l, now) }))}
              />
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
                      description: "The guests’ phones leave the table and show only your menu. To order again, they scan the QR code and you accept their first order again. The bill is not changed; take payment as usual.",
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
        cancelLabel={confirm?.cancel}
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

// Each kind of request has its own tint so the column can be read at a glance.
const TAG_TONE: Record<string, string> = {
  "First order": "bg-copper-100 text-copper-900",
  "Large order": "bg-status-pay-soft text-status-pay-ink",
  "Continue the tab": "bg-status-pay-soft text-status-pay-ink",
  "Wants to join": "bg-status-idle-soft text-status-idle-ink",
};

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
      className={cn("rounded-xl border bg-background p-3 shadow-sm", fresh ? "border-primary/50 ring-1 ring-primary/25" : "border-border/60")}
    >
      <header className="flex items-center justify-between gap-2">
        <span className="text-base font-semibold">{title}</span>
        <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", TAG_TONE[tag] ?? "bg-copper-100 text-copper-900")}>{tag}</span>
      </header>
      <p className="mb-2 mt-0.5 text-xs text-muted-foreground">
        {askedAgo(age, now)} · {endsIn(ends, now)}
      </p>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </article>
  );
}

// A small section of the table card ("Waiting to join", "Left the table"): the label, then each person as the guests
// above are shown, the name and under it a small grey line. `muted`: they are not at the table.
function PeopleSection({ label, people, muted = false }: { label: string; people: Array<{ key: number; title: string; detail: string }>; muted?: boolean }) {
  if (people.length === 0) return null;
  return (
    <div className="mb-2 border-t pt-2">
      <p className="text-xs font-medium text-gray-500">{label}</p>
      <ul>
        {people.map((p) => (
          <li key={p.key} className="py-1.5">
            <p className={`truncate text-sm ${muted ? "text-gray-500" : "font-medium text-gray-900"}`} title={p.title}>
              {p.title}
            </p>
            <p className="text-xs text-gray-500">{p.detail}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

// "From Karma's group (2 guests)" on a first order, when the owner may see the name.
function FromGroup({ who }: { who: { name: string | null; group_size: number } | undefined }) {
  if (!who?.name) return null;
  return (
    <p className="mb-1 truncate text-sm text-gray-600">
      From <span className="font-medium text-gray-900">{who.name}</span>&rsquo;s group ({who.group_size} {who.group_size === 1 ? "guest" : "guests"})
    </p>
  );
}

// "Sonam (Guest 4) asked to join Pema's table. Pema has not answered." With no name to show, the guest is a number and
// the captain "the person ordering", as before.
function JoinAsk({ who, guestNumber }: { who: { name: string | null; captain_name: string | null } | undefined; guestNumber: number }) {
  const captain = who?.captain_name;
  return (
    <p className="mb-2 text-sm text-gray-600">
      {who?.name ? (
        <>
          <span className="font-medium text-gray-900">{who.name}</span> (Guest {guestNumber})
        </>
      ) : (
        <>Guest {guestNumber}</>
      )}{" "}
      asked to join
      {captain ? (
        <>
          {" "}
          <span className="font-medium text-gray-900">{captain}</span>&rsquo;s table. Nobody at the table has answered.
        </>
      ) : (
        <> and nobody at the table has answered.</>
      )}
    </p>
  );
}

// The same dish at the same price is one row with a count, however many guests added it (like the receipt).
function Lines({ lines }: { lines: Line[] }) {
  return (
    <ul className="w-full divide-y">
      {groupLines(lines, receiptLineKey).map(({ line: l, quantity }, i) => (
        <li key={i} className="flex justify-between gap-2 py-1 text-sm">
          <span>
            {quantity} × {l.item_name}
            {l.size_name !== "Regular" && <span className="text-gray-500"> ({l.size_name})</span>}
          </span>
          <span className="shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">{money(l.unit_price * quantity)}</span>
        </li>
      ))}
    </ul>
  );
}

// The buttons of a card sit in one row with Decline: the card body is a wrapping row and this adds no box of its own.
const Buttons = ({ children }: { children: React.ReactNode }) => <div className="contents">{children}</div>;

function Primary({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...rest} className="h-11 min-w-[7rem] max-w-[16rem] flex-1 rounded-md bg-primary-strong px-3 text-sm font-semibold text-white hover:bg-copper-800 active:bg-copper-800 disabled:opacity-40 md:h-9">
      {children}
    </button>
  );
}

function Secondary({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...rest} className="h-11 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-muted active:bg-muted disabled:opacity-40 md:h-9">
      {children}
    </button>
  );
}

function Decline({ hint, ...rest }: { hint?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      title={hint}
      className="h-11 rounded-md px-3 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 md:h-9"
    >
      Decline
    </button>
  );
}
