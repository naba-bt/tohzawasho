"use client";

// "Try it": a pretend order on a pretend table named TEST, so the owner and the staff can rehearse the whole
// flow before a real customer does (plan 9.6). It goes to the kitchen and bar screens like any order. It is
// never billed and never counted in reports; the database guarantees that (migration 028).

import { useCallback, useEffect, useState, useTransition } from "react";
import { FlaskConical } from "lucide-react";
import toast from "react-hot-toast";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/shadcn-button";
import { getPractice, stopPractice, tryPractice } from "@/lib/actions/practice/actions";
import type { PracticeState } from "@/lib/practice/service";
import { practiceProgress, practiceStatusWords } from "@/lib/utils/practice";

const REFRESH_MS = 5_000;

export default function PracticeCard() {
  const [practice, setPractice] = useState<PracticeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const load = useCallback(async () => {
    const result = await getPractice();
    if (result.success) {
      setPractice(result.practice);
      setError(null);
    } else setError(result.error);
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const poll = setInterval(load, REFRESH_MS);
    return () => {
      clearTimeout(first);
      clearInterval(poll);
    };
  }, [load]);

  const start = () =>
    startTransition(async () => {
      const result = await tryPractice();
      if (result.success) toast.success("A practice order is on the screens now");
      else toast.error(result.error);
      load();
    });

  const end = () =>
    startTransition(async () => {
      const result = await stopPractice();
      if (result.success) toast.success("Practice ended");
      else toast.error(result.error);
      load();
    });

  const progress = practice ? practiceProgress(practice) : null;

  return (
    <Card className="p-6">
      <div className="mb-4 flex items-center gap-2">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10">
          <FlaskConical className="h-5 w-5 text-primary" />
        </div>
        <div>
          <h2 className="text-base font-semibold">Practice table</h2>
          <p className="text-xs text-muted-foreground">
            Try the whole flow with a pretend order. Nothing is charged and nothing shows in your reports.
          </p>
        </div>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}
      {practice === null && !error && <div className="h-16 animate-pulse rounded bg-muted" />}

      {practice && !practice.active && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Press <strong>Try it</strong>. A pretend order for table TEST appears on the kitchen
            {" "}and bar screens. Start it, make it ready, then press Serve in the Ready column.
          </p>
          <Button onClick={start} disabled={isPending} className="w-full">
            {isPending ? "Starting..." : "Try it"}
          </Button>
        </div>
      )}

      {practice && practice.active && (
        <div className="space-y-3">
          <ul className="divide-y rounded-lg border">
            {practice.lines.map((line, i) => (
              <li key={i} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span>
                  <span className="font-medium capitalize">{line.station}</span>: {line.quantity} × {line.item_name}
                </span>
                <span className="shrink-0 text-muted-foreground">{practiceStatusWords(line.status)}</span>
              </li>
            ))}
          </ul>
          {progress === "done" ? (
            <p className="rounded bg-green-50 px-3 py-2 text-sm text-green-800">
              Well done. The pretend order went all the way through. End the practice when you are ready.
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              Open the kitchen or bar screen, press Start, then Ready. Then press Serve in the Ready column.
            </p>
          )}
          <Button onClick={end} disabled={isPending} variant="outline" className="w-full">
            {isPending ? "Ending..." : "End practice"}
          </Button>
        </div>
      )}
    </Card>
  );
}
