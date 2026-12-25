"use client";

// The tables calling a waiter, on the Tables page: a Basic restaurant's only list of them (docs/plans/subscription-plans.md,
// 9.3). The same panel and cards as Requests on Orders. From 1280px it is a column beside the tables that stays also with no
// call waiting, so the tables never move when one arrives. Below that the cards sit under the page's title, only while a
// table is calling.
//
// While it is on the page the alert centre shows no pop-up card for a call, and a call opened from the bell stays here.

import { useEffect, useRef, useState } from "react";
import { ConciergeBell } from "lucide-react";
import { useFillToBottom } from "@/components/order/useFillToBottom";
import { RequestsEmpty } from "@/components/requests/RequestCard";
import { cn } from "@/lib/utils";
import { useStaffAlerts } from "./StaffAlerts";
import { useWaiterCalls } from "./useWaiterCalls";
import { WaiterCallCard } from "./WaiterCallCard";

export function WaiterCallsPanel() {
  const calls = useWaiterCalls();
  const empty = calls.length === 0;

  const { showCallsHere } = useStaffAlerts();
  useEffect(() => showCallsHere(), [showCallsHere]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (empty) return;
    const clock = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(clock);
  }, [empty]);

  // Empty, the column runs down to the bottom of the screen, like the one on Orders.
  const panel = useRef<HTMLElement | null>(null);
  useFillToBottom(panel, empty, { query: "(min-width: 1280px)", fromParent: true });

  return (
    <>
      {/* Outside the aside, which is not shown on a small screen without a call: a live region must already be there. */}
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {empty ? "" : calls.length === 1 ? "1 table is calling a waiter" : `${calls.length} tables are calling a waiter`}
      </p>
      <aside className={cn("min-w-0 xl:order-2", empty && "max-xl:hidden")}>
        <section
          ref={panel}
          aria-label="Waiter calls"
          className="xl:sticky xl:top-4 xl:flex xl:max-h-[calc(100dvh-2rem)] xl:flex-col xl:overflow-hidden xl:rounded-xl xl:border xl:bg-muted/40"
        >
          <h2 className="flex items-center gap-2 text-base font-semibold max-xl:mb-2.5 xl:h-[2.375rem] xl:shrink-0 xl:px-4 xl:pt-2 xl:text-[1.0625rem] xl:font-bold">
            Waiter calls
            {!empty && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                {calls.length}
                <span className="sr-only"> waiting</span>
              </span>
            )}
          </h2>
          {empty ? (
            <RequestsEmpty column icon={ConciergeBell} title="No calls right now" detail="When a guest calls a waiter, their table shows up here." />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:block xl:min-h-0 xl:space-y-3 xl:overflow-y-auto xl:overscroll-contain xl:px-3 xl:pb-3">
              {calls.map((call) => (
                <WaiterCallCard key={call.id} call={call} now={now} row />
              ))}
            </div>
          )}
        </section>
      </aside>
    </>
  );
}
