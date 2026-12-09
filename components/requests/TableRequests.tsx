"use client";

// The owner's Requests view (plan 14.5): what customers at the tables are asking, and the tables that are
// ordering. A first order, a large order, a party asking to continue its tab and a join the captain left
// unanswered each get a card with one clear answer. The owner (only) sees who is at each table: names, who holds the
// table and when each came in (plan next-party 3.7), from the board's `people`, and only names the guests gave on the
// screen that says the restaurant sees them; anyone else is "Guest 2". Names never go into a toast. The screen only
// shows and asks; every rule is checked again on the server, and a refusal (the total changed, someone else answered
// first) is shown in plain words and the board reloads.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import toast from "react-hot-toast";
import { ArrowUp, BellOff, ChevronDown, ChevronRight, Inbox, MoreHorizontal } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ResponsiveModal } from "@/components/ui/ResponsiveModal";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import CancelOrderDialog, { cancelOutcome } from "./CancelOrderDialog";

import {
  answerFirstOrder,
  answerJoin,
  answerLargeOrder,
  answerResume,
  cancelOrder,
  nobodyAtThisTable,
  removeGuest,
  seatNextGroup,
  unblockPhones,
  type SessionActionResult,
  type SessionBoard,
  type getSessionBoard,
} from "@/lib/actions/session/actions";
import { setOrderingPaused } from "@/lib/actions/settings/actions";
import type { OwnerRequestCard } from "@/lib/sessions/service";
import { CANT_REFRESH, noteIfStale } from "@/lib/client/stale-build";
import { answerOrder, readStaff } from "@/lib/client/staff-read";
import { groupLines, receiptLineKey } from "@/lib/utils/group-lines";
import ToGoBadge from "@/components/order/ToGoBadge";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import { primeAudioContext } from "@/lib/utils/notification-sound";
import { useStaffAlerts } from "@/components/staff/StaffAlerts";
import { Elapsed } from "@/components/ui/elapsed";
import { answerWaiterCall } from "@/lib/actions/waiter-call/actions";
import { useFillToBottom } from "@/components/order/useFillToBottom";
import { formatElapsed } from "@/lib/utils/ticket-age";
import { billClock } from "@/lib/utils/table-bills";
import { money } from "@/lib/utils/write-off";
import type { StaffSession } from "@/lib/sessions/service";
import { blockedLeftText, guestLabel, guestLines, leftLines, notServedSentence, pendingCount, waitingLines, waitTone } from "./helpers";

const REFRESH_MS = 15_000;

// From 1280px the requests are a column beside the tables; below that they are one slim line that opens them in a sheet,
// so a request arriving never pushes the tables down. (Rendered as the column on the server.)
const WIDE = "(min-width: 1280px)";
function useWide(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia(WIDE);
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () => window.matchMedia(WIDE).matches,
    () => true,
  );
}

type Line = { item_name: string; size_name: string; quantity: number; unit_price: number; to_go?: boolean };

// `visible`: the request column is shown. `reachable`: the full Guest ordering view is (always true when `visible` is).
export type RequestsState = { count: number; visible: boolean; reachable: boolean };

// Every Decline asks first (plan next-party 3.5): a mistaken tap costs nothing, so there is no Undo to race against.
// `calm`: nothing is lost by it (seating the next group), so its button is not red.
type Confirm = { title: string; description: string; label: string; cancel?: string; calm?: boolean; run: () => Promise<void> } | null;

export default function TableRequests({
  businessId,
  active,
  column = false,
  focus = 0,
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
  /** Goes up by one each time a request is opened from the bell or a notification: the column scrolls to the cards. */
  focus?: number;
  onState?: (state: RequestsState) => void;
}) {
  const [board, setBoard] = useState<SessionBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const wide = useWide();
  // Below 1280px the requests are not in a column beside the tables: one slim line opens them in this sheet.
  const [sheet, setSheet] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  // The group whose order the owner is about to cancel (the dialog says what is cancelled and what stays charged)
  const [cancelling, setCancelling] = useState<StaffSession | null>(null);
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
  const { unacknowledged, acknowledge, items: alerts, refresh: refreshAlerts } = useStaffAlerts();
  useEffect(() => {
    // Back online: read what was missed (the focus refresh above covers a phone woken from sleep).
    window.addEventListener("online", refresh);
    return () => window.removeEventListener("online", refresh);
  }, [refresh]);

  const count = pendingCount(board);
  // Tables calling a waiter sit in the column with the requests, so there is one place to look for who needs an answer.
  // (Only in the column: the full Guest ordering view is not where the owner is waiting to be called.)
  const calls = useMemo(() => (column ? alerts.filter((a) => a.kind === "waiter_call") : []), [alerts, column]);
  // Everything that is waiting for an answer in this box, a waiter's call included: it opens the bar below 1280px.
  // A call someone has already said On my way to needs nobody (lib/utils/attention.ts), so it does not count: its card stays
  // until Done, but it is not announced again for a table that is being seen to.
  const waiting = count + calls.filter((c) => c.state !== "on_the_way").length;
  // Only a restaurant that takes orders from guests' phones gets the Requests column (and the Guest ordering button).
  // With guest ordering off in Settings, or not part of the restaurant's plan, there is nothing to answer, so it is not
  // shown and the tables get the full width. A request that arrived before ordering was switched off still shows until
  // it is answered or runs out.
  // A first load the server refused also shows the column, with the error and a way to try again, rather than hiding
  // the place requests appear without a word.
  const visible = board !== null ? board.orderingEnabled || count > 0 : error !== null;
  // The full Guest ordering view (and its button) stays reachable while anything is left to handle, even with ordering
  // switched off: a group still at a table (Cancel order, Seat the next group) or a blocked phone.
  const reachable = visible || (board !== null && (board.sessions.length > 0 || board.blockedTables.length > 0));
  useEffect(() => {
    onState?.({ count: waiting, visible, reachable });
  }, [waiting, visible, reachable, onState]);

  // A new request: screen readers hear it, and on a wide screen scrolled down the tables a pill points back up to it.
  // Below 1280px the slim line shows it (and the alert centre rings); the sheet never opens by itself over the owner's work.
  const [seenCount, setSeenCount] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const [arrived, setArrived] = useState(false);
  if (waiting !== seenCount) {
    setSeenCount(waiting);
    if (waiting > seenCount) {
      setArrived(true);
      setAnnouncement(waiting === 1 ? "1 request is waiting for your answer" : `${waiting} requests are waiting for your answer`);
    }
  }
  const sectionRef = useRef<HTMLElement | null>(null);
  // The wide-screen panel scrolls its own list without a scrollbar; when more is below, the list fades out at the bottom
  // and a "More requests" button says so (and scrolls down).
  const listRef = useRef<HTMLDivElement | null>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  const checkMore = useCallback(() => {
    const el = listRef.current;
    setMoreBelow(!!el && el.scrollHeight - el.scrollTop - el.clientHeight > 8);
  }, []);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const watch = new ResizeObserver(checkMore);
    watch.observe(el);
    for (const child of el.children) watch.observe(child);
    return () => watch.disconnect();
  }, [checkMore, board]);
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const el = sectionRef.current;
    if (!el || !column) return;
    const watch = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { rootMargin: "-64px 0px 0px 0px" });
    watch.observe(el);
    return () => watch.disconnect();
  }, [column, visible, wide]);
  const showPill = column && wide && arrived && !inView && waiting > 0;
  const goToRequests = useCallback(() => {
    setArrived(false);
    if (!wide) {
      setSheet(true);
      return;
    }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    sectionRef.current?.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    sectionRef.current?.querySelector<HTMLElement>("article button:not(:disabled)")?.focus({ preventScroll: true });
  }, [wide]);
  // A request opened from the bell or a notification: once the column is on screen, go to it (once per opening).
  const focusedFor = useRef(0);
  useEffect(() => {
    if (focus === 0 || focus === focusedFor.current || !column || !active) return;
    focusedFor.current = focus;
    goToRequests();
  }, [focus, column, active, goToRequests]);

  // One answer: lock the card's buttons, ask the server, say what happened, and load the board again either way.
  // `done` is the message for a success, or a function that says it its own way (from what the server returned).
  const answer = async <T,>(id: string, ask: () => Promise<SessionActionResult<T>>, done: string | ((data: T) => void)) => {
    primeAudioContext();
    setBusy(id);
    try {
      const result = await ask();
      if (!result.success) toast.error(result.error);
      else if (typeof done === "string") toast.success(done);
      else done(result.data);
    } catch (error) {
      // An old build is told by the update banner; anything else is told here.
      if (!noteIfStale(error)) toast.error("Something went wrong. Try again.");
    } finally {
      // The card's buttons stay locked until the reload has taken the answered card away, so a second tap in between
      // cannot answer it twice and get a false "someone else answered" error.
      await refresh();
      setBusy(null);
    }
  };

  // Who sent a request and who holds its table, when the owner may see their names (null otherwise).
  const asking = (requestId: string) => board?.people?.requests[requestId];

  // "Pema's group" when the owner may see the captain's name, else "The group" (names only ever show on this screen).
  const groupWho = (sessionId: string | undefined): string => {
    const captain = sessionId ? board?.people?.sessions[sessionId]?.guests.find((g) => g.is_captain)?.name : null;
    return captain ? `${captain}\u2019s group` : "The group";
  };

  // The groups seated at the tables. A group whose first order is still waiting for the owner is not seated yet: it is
  // only the "First order" card above (Accept or Decline), and comes here once accepted. A first order that ran out
  // goes back to the guests' list, so such a group is never left with no card at all.
  const seated = useMemo(() => (board?.sessions ?? []).filter((s) => s.status !== "awaiting_staff"), [board]);

  // A call has two answers: "On my way" the moment someone goes (the guest sees it, and it stays here so the others know),
  // then "Done" once the table has been seen to.
  const answerCall = async (id: string, answer: "on_my_way" | "done") => {
    primeAudioContext();
    acknowledge(id); // stop its repeating ring at once
    setBusy(id);
    try {
      const result = await answerWaiterCall({ callId: id, answer });
      if (!result.success) toast.error(result.error);
    } catch (error) {
      if (!noteIfStale(error)) toast.error("Something went wrong. Try again.");
    } finally {
      setBusy(null);
      refreshAlerts();
    }
  };

  const sorted = useMemo(() => {
    if (!board) return [];
    return [
      ...calls.map((call) => ({ kind: "call" as const, at: call.at, call })),
      ...board.firstOrders.map((card) => ({ kind: "first" as const, at: card.asked_at, card })),
      ...board.largeOrders.map((card) => ({ kind: "large" as const, at: card.asked_at, card })),
      ...board.resumes.map((card) => ({ kind: "resume" as const, at: card.asked_at, card })),
      ...board.joins.map((card) => ({ kind: "join" as const, at: card.asked_at, card })),
    ].sort(
      // A first order always comes before a friend asking to join, even when it arrived later: a table waiting to order
      // matters more than a guest waiting to be let in. Within a kind, the oldest first.
      (a, b) => REQUEST_RANK[a.kind] - REQUEST_RANK[b.kind] || a.at.localeCompare(b.at),
    );
  }, [board, calls]);

  // Nothing to answer: the wide-screen column still runs down to the bottom of the screen, like the empty Takeaway tab
  // beside it, with the message in the middle, so the page does not stop halfway. (`visible` too: the section only
  // exists once the board says guest ordering is on.)
  useFillToBottom(sectionRef, column && active && visible && sorted.length === 0, { query: "(min-width: 1280px)", fromParent: true });

  if (sheet && sorted.length === 0) setSheet(false);
  const cards = sorted.map((item) => {
            if (item.kind === "call") {
              const call = item.call;
              return (
                <Card
                  key={call.id}
                  id={call.id}
                  fresh={unacknowledged.has(call.id)}
                  onTap={acknowledge}
                  title={`Table ${call.table}`}
                  tag="Calling a waiter"
                  // A call answered with On my way on the previous release still shows who is going.
                  who={call.state === "on_the_way" ? (call.by ? `${call.by} is on the way` : "You're on the way") : undefined}
                  age={call.at}
                  // A call has no end of its own; the colour of its wait runs to 15 minutes.
                  ends={new Date(Date.parse(call.at) + 15 * 60_000).toISOString()}
                  now={now}
                  row={column && wide}
                >
                  <button
                    type="button"
                    disabled={busy === call.id}
                    onClick={() => answerCall(call.id, call.state === "on_the_way" ? "done" : "on_my_way")}
                    aria-label={
                      call.state === "on_the_way" ? `Done: Table ${call.table} has been seen to` : `On my way to Table ${call.table}`
                    }
                    className="min-h-11 rounded-lg bg-primary-strong px-4 text-sm font-semibold text-white hover:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40 md:min-h-9"
                  >
                    {call.state === "on_the_way" ? "Done" : "On my way"}
                  </button>
                </Card>
              );
            }
            if (item.kind === "first") {
              const card = item.card;
              // Every unpaid bill at the table, each named in the answer (plan next-party 6.3), so Accept can only land on a bill
              // the owner was shown. A bill a group holds by phone is not added to (D25: Accept starts a new bill and that
              // group pays its own); a bill a waiter took is asked about (D26: the same group, or a new one).
              const waiterBill = card.unpaid_bills.find((b) => !b.group) ?? null;
              const phoneBills = card.unpaid_bills.filter((b) => b.group);
              const sentence = (b: (typeof phoneBills)[number]) => {
                const since = billClock(b.since);
                const what = `${groupWho(b.group?.session_id)} (${since ? `since ${since}, ` : ""}${money(b.total)})`;
                return b.group?.status === "settling" ? `${what} is paying its own bill.` : `${what} stops ordering and pays its own bill.`;
              };
              const accepted = (msg: string) => `Table ${card.table_number}: ${msg}`;
              return (
                <Card key={card.request_id} id={card.request_id} fresh={unacknowledged.has(card.request_id)} onTap={acknowledge} title={`Table ${card.table_number}`} tag="First order" who={fromGroup(asking(card.request_id))} age={card.asked_at} ends={card.expires_at} now={now} row={column && wide}>
                  <Lines inline={column} lines={card.lines} total={card.total} />
                  {waiterBill ? (
                    <>
                      <p className="w-full rounded-md bg-copper-50 px-2 py-1.5 text-sm text-primary-ink">
                        This table already has a bill{billClock(waiterBill.since) ? ` from ${billClock(waiterBill.since)}` : ""} ({money(waiterBill.total)}), taken by a waiter.{" "}
                        <span className="font-semibold">Is this the same group?</span>
                        {phoneBills.map((b) => (
                          <span key={b.order_id} className="mt-1 block">
                            {sentence(b)}
                          </span>
                        ))}
                      </p>
                      <Buttons>
                        <Primary
                          disabled={busy === card.request_id}
                          onClick={() =>
                            answer(
                              card.request_id,
                              () =>
                                answerFirstOrder({
                                  requestId: card.request_id,
                                  decision: "accept",
                                  expectedTotal: waiterBill.total_if_continued,
                                  bill: { kind: "continue", orderId: waiterBill.order_id },
                                }),
                              accepted("added to that bill"),
                            )
                          }
                        >
                          Same group: add to that bill
                        </Primary>
                        <Secondary
                          disabled={busy === card.request_id}
                          onClick={() =>
                            answer(
                              card.request_id,
                              () => answerFirstOrder({ requestId: card.request_id, decision: "accept", expectedTotal: card.total, bill: { kind: "new" } }),
                              accepted("accepted on a new bill"),
                            )
                          }
                        >
                          New group: separate bill
                        </Secondary>
                      </Buttons>
                    </>
                  ) : (
                    <>
                      {phoneBills.length > 0 && (
                        <p className="w-full rounded-md bg-copper-50 px-2 py-1.5 text-sm text-primary-ink">
                          A new bill.{" "}
                          {phoneBills.map((b) => (
                            <span key={b.order_id}>{sentence(b)} </span>
                          ))}
                        </p>
                      )}
                      <Buttons>
                        <Primary
                          disabled={busy === card.request_id}
                          onClick={() =>
                            answer(
                              card.request_id,
                              () =>
                                answerFirstOrder({
                                  requestId: card.request_id,
                                  decision: "accept",
                                  expectedTotal: card.total,
                                  ...(phoneBills.length > 0 ? { bill: { kind: "new" as const } } : {}),
                                }),
                              accepted("order accepted"),
                            )
                          }
                        >
                          Accept
                        </Primary>
                      </Buttons>
                    </>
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
                <Card key={card.request_id} id={card.request_id} fresh={unacknowledged.has(card.request_id)} onTap={acknowledge} title={`Table ${card.table_number}`} tag="Large order" who={asking(card.request_id)?.name ?? undefined} age={card.asked_at} ends={card.expires_at} now={now} row={column && wide}>
                  <Lines inline={column} lines={card.lines} total={card.total} />
                  <Buttons>
                    <Primary
                      disabled={busy === card.request_id}
                      onClick={() => answer(card.request_id, () => answerLargeOrder({ requestId: card.request_id, decision: "accept", expectedTotal: card.total }), `Table ${card.table_number}: order accepted`)}
                    >
                      Accept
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
                <Card key={card.request_id} id={card.request_id} fresh={unacknowledged.has(card.request_id)} onTap={acknowledge} title={`Table ${card.table_number}`} tag="Continue the tab" age={card.asked_at} ends={card.expires_at} now={now} row={column && wide}>
                  <p className="w-full text-sm text-muted-foreground">The party that went quiet {formatElapsed(now - new Date(card.idle_since).getTime())} ago is back and wants to carry on with its tab.</p>
                  <Lines inline={column} lines={card.lines} />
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
            // the group asked of, when it is still ordering from its phones (a paying group cannot be seated again)
            const seatable = (board?.sessions ?? []).find((g) => g.session_id === card.session_id && g.status === "open") ?? null;
            return (
              <Card key={card.request_id} id={card.request_id} fresh={unacknowledged.has(card.request_id)} onTap={acknowledge} title={`Table ${card.table_number}`} tag="Wants to join" who={joiner(asking(card.request_id), card.guest_number)} age={card.asked_at} ends={card.expires_at} now={now} row={column && wide}>
                <JoinAsk who={asking(card.request_id)} card={card} />
                <Buttons>
                  <Primary
                    disabled={busy === card.request_id}
                    onClick={() => answer(card.request_id, () => answerJoin({ requestId: card.request_id, decision: "allow" }), `Table ${card.table_number}: guest ${card.guest_number} allowed`)}
                  >
                    Allow
                  </Primary>
                  {/* For a group that has left the table while the app still counts it as eating (a dish was never tapped
                      Served): the earlier group pays its own bill and this phone starts its own order (plan next-party D27). */}
                  {seatable && (
                    <Secondary
                      disabled={busy === card.request_id}
                      onClick={() =>
                        setConfirm({
                          title: `Seat ${asking(card.request_id)?.name ?? `guest ${card.guest_number}`} as a new group?`,
                          description: `${groupWho(card.session_id)} stops ordering from their phones and pays its own bill. ${notServedSentence(seatable.not_served)}`.trim(),
                          label: "Seat as a new group",
                          cancel: "Keep it",
                          calm: true,
                          run: () => answer(card.request_id, () => answerJoin({ requestId: card.request_id, decision: "seat_new" }), `Table ${card.table_number}: seated as a new group`),
                        })
                      }
                    >
                      Seat as a new group
                    </Secondary>
                  )}
                  {/* For a draft nobody has sent: its people have left, so this phone gets the table, the earlier guests are out
                      (they may ask again) and the unsent list is cleared. Never offered for a group that has sent its order. */}
                  {card.session_draft && (
                    <Secondary
                      disabled={busy === card.request_id}
                      onClick={() =>
                        setConfirm({
                          title: `Give Table ${card.table_number} to ${asking(card.request_id)?.name ?? `guest ${card.guest_number}`}?`,
                          description: `Whoever started this list is taken off the table and ${unsentList(card.draft_dishes)} is cleared. Nothing was sent, so no order, bill or kitchen queue changes. Use this when they have left.`,
                          label: "Give the table",
                          cancel: "Keep it",
                          run: () => answer(card.request_id, () => answerJoin({ requestId: card.request_id, decision: "give_table" }), `Table ${card.table_number}: given to guest ${card.guest_number}`),
                        })
                      }
                    >
                      Give the table
                    </Secondary>
                  )}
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
          });

  if (!active) return null;
  // The column is only there when customers can order from their phones; otherwise there is nothing to answer.
  if (column && !visible) return null;

  return (
    <div className={column ? "space-y-3 xl:flex xl:h-full xl:flex-col" : "space-y-6 p-3 sm:p-4"}>
      {error && (
        <p role="alert" className="flex items-center justify-between gap-3 rounded-lg bg-copper-100 px-3 py-1.5 text-sm text-primary-ink">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void refresh()}
            className="min-h-11 shrink-0 font-semibold underline underline-offset-2 md:min-h-9 coarse:min-h-11"
          >
            Try again
          </button>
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

      {column && !wide ? (
        sorted.length > 0 && (
          <>
            <button
              type="button"
              onClick={() => {
                setArrived(false);
                setSheet(true);
              }}
              aria-haspopup="dialog"
              className="mb-4 flex min-h-12 w-full items-center gap-3 rounded-xl border border-primary/40 bg-primary/5 px-3 py-2 text-left transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary-ink">
                <Inbox className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1 text-sm">
                <span className="font-semibold tabular-nums">{sorted.length}</span> {sorted.length === 1 ? "request is" : "requests are"} waiting
              </span>
              <span className="flex shrink-0 items-center gap-0.5 text-sm font-medium text-primary-ink">
                View
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </span>
            </button>
            <ResponsiveModal
              open={sheet}
              onOpenChange={setSheet}
              title={`Requests (${sorted.length})`}
              description="Answer each one. Guests are waiting at their tables."
              className="sm:max-w-4xl"
            >
              {/* Orders on the left, calls and joins together on the right, side by side, so a call or a friend asking to
                  join is seen without scrolling past the orders. With only one of them there is nothing to compare, so
                  its cards run two across. On a phone the columns stack. */}
              <SheetColumns
                groups={SHEET_GROUPS.map(({ label, kinds }) => ({
                  label,
                  cards: sorted.flatMap((item, i) => ((kinds as readonly string[]).includes(item.kind) ? [cards[i]] : [])),
                })).filter((g) => g.cards.length > 0)}
              />
            </ResponsiveModal>
          </>
        )
      ) : (
      <section
        ref={sectionRef}
        aria-label="Requests"
        // Below 1280px the box stacks above the tables, and stays even when empty (a short "Nothing is waiting" line), so
        // the place to look for requests never disappears at some screen sizes.
        // In the full Guest ordering view the requests are answered in the column beside the tables, so an empty list
        // is not shown here; one that arrives while this view is open still shows, so it is not missed.
        className={
          column
            ? cn(
                // From 1280px it is a plain column (a heading, then the cards, like the other sections of the page) that fills the
                // height beside the tables. Below that it is a bar with a border that opens to show the cards.
                // From 1280px one white panel that stays at the top of the screen while the tables scroll, and scrolls its
                // own list when there are more requests than fit.
                // A shade deeper than the warm page, so the white request cards on it stand out (and the empty
                // column still reads as a panel).
                // The column never spreads across the page when a request arrives: the tables beside it stay where they are.
                "rounded-xl border bg-muted/40 xl:sticky xl:top-4 xl:flex xl:max-h-[calc(100dvh-2rem)] xl:flex-col xl:overflow-hidden",
              )
            : sorted.length === 0
              ? "hidden"
              : undefined
        }
      >
        {column ? (
          <h2 className="text-base font-semibold xl:flex xl:h-[2.375rem] xl:shrink-0 xl:items-center xl:px-4 xl:pt-2 xl:text-[1.0625rem] xl:font-bold">
            <span className="flex items-center gap-2">
              Requests
              {sorted.length > 0 && (
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                  {sorted.length}
                  <span className="sr-only"> waiting</span>
                </span>
              )}
            </span>
          </h2>
        ) : (
          <h2 className="mb-2 text-lg font-semibold">Requests</h2>
        )}
        {!board && !error && (
          <EmptyState column={column} icon={Inbox} title="Loading requests…" />
        )}
        {board && sorted.length === 0 && (
          <EmptyState
            column={column}
            icon={board.orderingEnabled ? Inbox : BellOff}
            title={board.orderingEnabled ? "No requests right now" : "Guest ordering is off"}
            detail={
              board.orderingEnabled
                ? "First orders, friends asking to join and waiter calls will show up here."
                : "Turn it on to get orders and join requests from guests' phones."
            }
          />
        )}
        {/* In the panel the requests are rows split by thin lines (boxes inside a box would be heavy); the list scrolls
            on its own, never sideways, and fades out at the bottom when there is more below. */}
        <div
          className={
            column
              ? cn(
                  "space-y-3 px-3 pb-3 xl:min-h-0 xl:overflow-y-auto xl:overflow-x-hidden xl:overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
                  moreBelow && "xl:[mask-image:linear-gradient(to_bottom,black_calc(100%-4rem),transparent)]",
                  sorted.length === 0 && "hidden",
                )
              : "grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
          }
          ref={listRef}
          onScroll={checkMore}
        >
          {cards}
        </div>
        {column && moreBelow && (
          <button
            type="button"
            onClick={() => listRef.current?.scrollBy({ top: listRef.current.clientHeight * 0.8, behavior: "smooth" })}
            className="hidden shrink-0 items-center justify-center gap-1.5 border-t py-2.5 text-sm font-medium text-primary-ink hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring xl:flex"
          >
            More requests
            <ChevronDown className="size-4" aria-hidden="true" />
          </button>
        )}
        {/* Last in the section, so these invisible or floating parts never push the panel down from the tab bar's line. */}
        <p className="sr-only" aria-live="polite" aria-atomic="true">
          {announcement}
        </p>
        {showPill && (
          <button
            type="button"
            onClick={goToRequests}
            className="fixed bottom-6 right-6 z-40 inline-flex min-h-11 items-center gap-2 rounded-full bg-primary-strong px-4 text-sm font-semibold text-white shadow-lg transition-colors hover:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2"
          >
            <ArrowUp className="size-4" aria-hidden="true" />
            {waiting === 1 ? "New request" : `${waiting} requests waiting`}
          </button>
        )}
      </section>
      )}

      {!column && (
      <>
      <section aria-label="At the tables">
        <h2 className="mb-2 text-lg font-semibold">At the tables</h2>
        {board && seated.length === 0 && <p className="py-4 text-center text-muted-foreground">No group is at a table from their phones</p>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {seated.map((s) => {
            // The table's host (the captain), named beside the table as on the Orders cards.
            const host = board?.people?.sessions[s.session_id]?.guests.find((g) => g.is_captain)?.name;
            return (
            <article key={s.session_id} className="rounded-lg border bg-white p-3 shadow-sm">
              <header className="mb-2">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 truncate text-lg font-bold">
                    Table {s.table_number}
                    {host && <span className="font-normal text-muted-foreground"> · {host}</span>}
                  </span>
                  <span className="shrink-0 whitespace-nowrap text-sm tabular-nums text-gray-600">
                    {s.status === "settling" ? `Paying · ${money(s.tab.total)}` : `Bill ${money(s.tab.total)}`}
                  </span>
                </div>
                {billClock(s.since) && <p className="text-xs text-gray-500">since {billClock(s.since)}</p>}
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
                          {g.is_captain && <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">Captain</span>}
                        </p>
                        {detail && <p className="text-xs text-gray-500">{detail}</p>}
                        {earlier && <p className="text-xs text-gray-500">{earlier}</p>}
                      </div>
                      {!g.is_captain && s.status === "open" && (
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
                people={(s.status === "settling" ? [] : board?.people?.sessions[s.session_id]?.waiting ?? []).map((w) => ({ key: w.guest_number, ...waitingLines(w, now) }))}
              />
              <PeopleSection
                label="Left the table"
                muted
                people={(board?.people?.sessions[s.session_id]?.left ?? []).map((l) => ({ key: l.guest_number, ...leftLines(l, now) }))}
              />
              <div className="flex items-center gap-2">
                {/* One main button (plan next-party D28): the group stops ordering from its phones and pays its own bill;
                    nothing is cancelled. The dishes still being made stay on the bill. */}
                {s.status === "open" && (
                  <Primary
                    disabled={busy === s.session_id}
                    onClick={() =>
                      setConfirm({
                        title: `Seat the next group at Table ${s.table_number}?`,
                        description: `${billClock(s.since) ? `The group that came at ${billClock(s.since)}` : "This group"} stops ordering from their phones. Their bill stays open; take payment at the counter as usual. The next group can scan and start a new order. ${notServedSentence(s.not_served)}`.trim(),
                        label: "Seat the next group",
                        cancel: "Keep ordering",
                        calm: true,
                        run: () =>
                          answer(
                            s.session_id,
                            () => seatNextGroup({ sessionId: s.session_id, expectedOrderId: s.tab.orderId }),
                            `Table ${s.table_number}: the next group can sit down`,
                          ),
                      })
                    }
                  >
                    Seat the next group
                  </Primary>
                )}
                {s.status === "settling" && <p className="min-w-0 flex-1 text-sm text-gray-500">Paying at the counter. Ends when the bill is paid.</p>}
                {/* The guests changed their mind: the dishes nobody has started are cancelled; what the kitchen started
                    stays on the bill and is charged (not charging it is the bill's Write off, on Orders -> Tables).
                    With nothing else to offer it is a plain button: a menu holding one item hides it for no reason. */}
                {!s.can_check_nobody ? (
                  <Secondary disabled={busy === s.session_id} onClick={() => setCancelling(s)}>
                    Cancel order
                  </Secondary>
                ) : (
                /* modal={false}: a dialog opened from a menu item must not leave the page unclickable (pointer-events: none on the body) */
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger
                    aria-label={`More for Table ${s.table_number}`}
                    disabled={busy === s.session_id}
                    className="ml-auto flex size-12 shrink-0 items-center justify-center rounded-lg border border-gray-300 text-gray-700 active:bg-gray-100 disabled:opacity-40"
                  >
                    <MoreHorizontal className="size-5" aria-hidden />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        className="min-h-11"
                        onSelect={() =>
                          setConfirm({
                            title: `Nobody at Table ${s.table_number}?`,
                            description: "The order is cancelled and the table closed. That phone cannot order here for 24 hours.",
                            label: "Nobody is here",
                            run: () => answer(s.session_id, () => nobodyAtThisTable({ tableId: s.table_id }), `Table ${s.table_number}: order taken back`),
                          })
                        }
                      >
                        Nobody here?
                      </DropdownMenuItem>
                    <DropdownMenuItem className="min-h-11" onSelect={() => setCancelling(s)}>
                      Cancel order
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                )}
              </div>
            </article>
            );
          })}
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
                  A phone is blocked here for another {blockedLeftText(b.blocked_until, now)}. It ends by itself.
                </p>
                <Secondary
                  disabled={busy === b.table_id}
                  onClick={() =>
                    setConfirm({
                      title: `Let the phone back in at Table ${b.table_number}?`,
                      description: "That phone can order at this table again.",
                      label: "Let it back in",
                      run: () => answer(b.table_id, () => unblockPhones({ tableId: b.table_id }), `Table ${b.table_number}: phone let back in`),
                    })
                  }
                >
                  Let it back in now
                </Secondary>
              </article>
            ))}
          </div>
        </section>
      )}
      </>
      )}

      {cancelling && (
        <CancelOrderDialog
          tableNumber={cancelling.table_number}
          tab={cancelling.tab}
          onCancel={() => setCancelling(null)}
          onConfirm={() => {
            const s = cancelling;
            setCancelling(null);
            // The bill the dialog showed is sent: if another bill took its place by now, nothing is cancelled. What was
            // started is decided on the server, and the message says what it actually did.
            void answer(
              s.session_id,
              () => cancelOrder({ sessionId: s.session_id, expectedOrderId: s.tab.orderId }),
              (done) => toast.success(cancelOutcome(s.table_number, done)),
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
        destructive={!confirm?.calm}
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

// The columns of the sheet below 1280px: what to accept on the left (a first order matters most), and the quick asks of
// guests, a waiter's call and a friend asking to join, together on the right.
const SHEET_GROUPS = [
  { label: "Orders", kinds: ["first", "large", "resume"] },
  { label: "Calls and joins", kinds: ["call", "join"] },
] as const;

function SheetColumns({ groups }: { groups: Array<{ label: string; cards: React.ReactNode[] }> }) {
  const single = groups.length === 1;
  const columns = groups.length;
  return (
    <div
      style={{ "--columns": columns } as React.CSSProperties}
      className={cn("grid items-start gap-x-4 gap-y-6", !single && "md:[grid-template-columns:repeat(var(--columns),minmax(0,1fr))]")}
    >
      {groups.map((g) => (
        <section key={g.label} aria-label={g.label} className="min-w-0">
          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
            {g.label}
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{g.cards.length}</span>
          </h3>
          <div className={cn("grid items-start gap-3", single && "md:grid-cols-2")}>{g.cards}</div>
        </section>
      ))}
    </div>
  );
}

// What the owner is shown first. A first order outranks everything; a friend asking to join comes last.
const REQUEST_RANK = { first: 0, call: 1, large: 2, resume: 3, join: 4 } as const;

// Each kind of request has its own chip colour so the column can be read at a glance.
const TAG_TONE: Record<string, string> = {
  "First order": "bg-copper-100 text-copper-900",
  "Large order": "bg-status-pay-soft text-status-pay-ink",
  "Continue the tab": "bg-status-pay-soft text-status-pay-ink",
  "Wants to join": "bg-status-idle-soft text-status-idle-ink",
  "Calling a waiter": "bg-status-late-soft text-status-late-ink",
};

// Nothing to answer (or nothing loaded yet): an icon, what it means and what will appear. On a wide screen it is a dashed
// panel that fills the column; on a narrow one it is a short block inside the bar.
function EmptyState({
  column,
  icon: Icon,
  title,
  detail,
}: {
  column: boolean;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  title: string;
  detail?: string;
}) {
  return (
    <div
      role="status"
      className={cn(
        "px-6 text-center",
        // On a wide screen the panel runs to the bottom of the screen (useFillToBottom) and the message sits in its
        // middle. Below 1280px the bar's own line says it instead.
        column ? "max-xl:hidden xl:flex xl:flex-1 xl:flex-col xl:justify-center xl:py-14" : "py-8",
      )}
    >
      <div className="flex flex-col items-center gap-1">
        <span className="mb-2 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Icon className="size-5" aria-hidden={true} />
        </span>
        <p className="text-sm font-medium text-foreground">{title}</p>
        {detail && <p className="max-w-[16rem] text-sm text-muted-foreground">{detail}</p>}
      </div>
    </div>
  );
}

function Card({
  id,
  fresh,
  onTap,
  title,
  tag,
  who,
  age,
  ends,
  now,
  row = false,
  children,
}: {
  id: string;
  /** A row in the Orders page's Requests panel rather than a card of its own. */
  row?: boolean;
  /** Not tapped yet: its alarm is still repeating. */
  fresh: boolean;
  onTap: (id: string) => void;
  title: string;
  tag: string;
  /** Who is asking, when the owner may see it: "Karma", "Dawa (Guest 2)". */
  who?: string;
  age: string;
  ends: string;
  now: number;
  children: React.ReactNode;
}) {
  const tone = waitTone(age, ends, now);
  return (
    <article
      onClick={() => onTap(id)}
      // Reaching the card with the keyboard (Tab onto one of its buttons) counts as seeing it, as a tap does.
      onFocus={() => fresh && onTap(id)}
      className={cn(
        // A white card. In the panel the cards sit on its grey, each with a soft shadow, so they stand apart without lines
        // between them.
        row
          ? "rounded-xl bg-background p-4 shadow-sm ring-1 ring-black/[0.04]"
          : "rounded-xl border border-border/70 bg-background p-4 shadow-sm",
      )}
    >
      {/* Every kind the same way: the table and, on the right, what it is asking; under them who is asking and how long they
          have waited. What they want and the answer buttons follow. */}
      <header className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate text-base font-semibold">
          {title}
          {fresh && <span className="sr-only"> (new)</span>}
        </span>
        <span className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium", TAG_TONE[tag] ?? "bg-copper-100 text-copper-900")}>{tag}</span>
      </header>
      <p className="mb-3 mt-1 flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
        {who && (
          <>
            <span className="truncate font-medium text-foreground">{who}</span>
            <span aria-hidden="true">·</span>
          </>
        )}
        {/* How long the guest has waited: the text turns amber, then red, as the request nears the end of
            its time (it then drops by itself, and the guest is told). Coloured text only, no pill, so the card stays quiet. */}
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-semibold tabular-nums",
            tone === "late" ? "text-status-late-ink" : tone === "warn" ? "text-status-pay-ink" : "",
          )}
        >
          <span className="sr-only">Waiting </span>
          <Elapsed since={age} />
        </span>
      </p>
      <div className={cn("flex flex-wrap items-center gap-x-2", row ? "gap-y-3" : "gap-y-4")}>{children}</div>
    </article>
  );
}

// Who sent a first order, for the line under the table: "Karma", or "Karma's group of 3". No name given: nothing.
function fromGroup(who: { name: string | null; group_size: number } | undefined): string | undefined {
  if (!who?.name) return undefined;
  return who.group_size > 1 ? `${who.name}'s group of ${who.group_size}` : who.name;
}

// Who wants to join: "Sonam (Guest 4)", or "Guest 4" when there is no name to show.
function joiner(who: { name: string | null } | undefined, guestNumber: number): string {
  return who?.name ? `${who.name} (Guest ${guestNumber})` : `Guest ${guestNumber}`;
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

// What a join request asks, under the line that names the guest: "Asked to join Pema's table. Nobody there has answered."
// With no captain's name to show, "the table".
function JoinAsk({ who, card }: { who: { captain_name: string | null } | undefined; card: OwnerRequestCard }) {
  const captain = who?.captain_name;
  return (
    <>
      <p className="mb-2 w-full text-sm text-muted-foreground">
        {card.new_here ? "Says they are new here, not with the group at the table. " : <>Asked to join{" "}</>}
        {card.new_here ? null : captain ? (
          <>
            <span className="font-medium text-foreground">{captain}</span>&rsquo;s table
          </>
        ) : (
          "the table"
        )}
        {card.new_here ? null : ". Nobody there has answered."}
      </p>
      {/* A draft is shown to the owner nowhere else: how long it has been quiet and what is in it, so "Give the table" is an
          informed choice. Never the dishes' names, only how many. */}
      {card.session_draft && card.draft_idle_minutes !== null && (
        <p className="mb-2 w-full text-sm text-muted-foreground">
          Unsent list, nobody has touched it for {card.draft_idle_minutes < 1 ? "under a minute" : `${card.draft_idle_minutes} min`}. {card.draft_dishes ? `${dishCount(card.draft_dishes)} in it.` : "Nothing in it."}
        </p>
      )}
    </>
  );
}

const dishCount = (n: number): string => `${n} ${n === 1 ? "dish" : "dishes"}`;

// The list a draft holds, for the confirmation: "the unsent list (2 dishes)", or "the empty list".
const unsentList = (dishes: number | null): string => (dishes ? `the unsent list (${dishCount(dishes)})` : "the empty list");

// The same dish at the same price is one row with a count, however many guests added it (like the receipt).
function Lines({ lines, total, inline = false }: { lines: Line[]; total?: number; inline?: boolean }) {
  // A dish to go is not counted with the same dish eaten here.
  const lineKeyOf = (l: Line) => `${receiptLineKey(l)}${l.to_go ? "|go" : ""}`;
  const grouped = groupLines(lines, lineKeyOf);
  // On a card in the Orders page panel: one dish a line, the size in grey, and under them the total, as on the bill, just
  // above the button that accepts it.
  if (inline) {
    return (
      <ul className="w-full space-y-1 text-sm">
        {grouped.map(({ line: l, quantity }, i) => (
          <li key={i} className="truncate">
            <span className="font-medium tabular-nums">{quantity} ×</span> {l.item_name}
            {l.size_name !== "Regular" && <span className="text-muted-foreground"> ({l.size_name.replace(/\s*\(.*\)$/, "")})</span>}
            {l.to_go && <ToGoBadge className="ml-1.5 align-middle" />}
          </li>
        ))}
        {total !== undefined && (
          <li className="!mt-2.5 flex justify-between gap-3 border-t border-border/60 pt-2.5 font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{money(total)}</span>
          </li>
        )}
      </ul>
    );
  }
  return (
    // The dishes as a quiet block under the table's heading: what was ordered, without a price per line, and the total the
    // owner decides on at the end.
    <ul className="w-full space-y-1.5 rounded-lg bg-muted/50 px-3 py-2.5">
      {groupLines(lines, lineKeyOf).map(({ line: l, quantity }, i) => (
        <li key={i} className="text-sm">
          <span className="font-medium tabular-nums">{quantity} ×</span> {l.item_name}
          {l.size_name !== "Regular" && <span className="text-muted-foreground"> · {l.size_name}</span>}
          {l.to_go && <ToGoBadge className="ml-1.5 align-middle" />}
        </li>
      ))}
      {total !== undefined && (
        <li className="mt-2 flex justify-between gap-3 border-t border-border/60 pt-2 text-sm font-semibold">
          <span>Total</span>
          <span className="tabular-nums">{money(total)}</span>
        </li>
      )}
    </ul>
  );
}

// The buttons of a card sit in one row with Decline: the card body is a wrapping row and this adds no box of its own.
const Buttons = ({ children }: { children: React.ReactNode }) => <div className="contents">{children}</div>;

function Primary({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...rest} className="order-last h-11 min-w-[7rem] flex-1 rounded-md bg-primary-strong px-3 text-sm font-semibold text-white hover:bg-copper-800 active:bg-copper-800 disabled:opacity-40 md:h-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 coarse:h-11">
      {children}
    </button>
  );
}

function Secondary({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...rest} className="h-11 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-muted active:bg-muted disabled:opacity-40 md:h-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 coarse:h-11">
      {children}
    </button>
  );
}

// The hint sits under the buttons, not in a tooltip, so it reads on a phone or tablet too.
function Decline({ hint, ...rest }: { hint?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <>
      <button
        {...rest}
        className="h-11 min-w-[6rem] flex-1 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-40 md:h-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 coarse:h-11"
      >
        Decline
      </button>
      {hint && <p className="order-last -mt-1 basis-full text-xs text-muted-foreground">{hint}</p>}
    </>
  );
}
