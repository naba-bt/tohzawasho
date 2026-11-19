"use client";

// "Prep list: how long to collect orders before the kitchen is told" (plan 13.2). Off, 5, 10 or 15 minutes.
// A batch is a view and a notification, never a delay: every order still reaches the screen at once.

import { useEffect, useState, useTransition } from "react";
import { ListChecks } from "lucide-react";
import toast from "react-hot-toast";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/shadcn-button";
import { getBatchWindow, updateBatchWindow } from "@/lib/actions/settings/actions";

const CHOICES = [
  { minutes: 0, label: "Off" },
  { minutes: 5, label: "5 min" },
  { minutes: 10, label: "10 min" },
  { minutes: 15, label: "15 min" },
];

export default function BatchWindowCard() {
  const [saved, setSaved] = useState<number | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    getBatchWindow().then((result) => {
      if (result.success && result.minutes !== undefined) {
        setSaved(result.minutes);
        setChosen(result.minutes);
      } else setError(result.error ?? "Failed to load");
    });
  }, []);

  const save = () => {
    if (chosen === null) return;
    startTransition(async () => {
      const result = await updateBatchWindow(chosen);
      if (result.success) {
        toast.success("Prep list setting saved");
        setSaved(chosen);
      } else toast.error(result.error ?? "Failed to save");
    });
  };

  return (
    <Card className="p-6">
      <div className="flex items-center gap-2 mb-4">
        <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
          <ListChecks className="h-5 w-5 text-primary" />
        </div>
        <div>
          <h2 className="font-semibold text-base">Prep list</h2>
          <p className="text-xs text-muted-foreground">
            Add up the same dish across tables, and tell the kitchen when a round is ready to start
          </p>
        </div>
      </div>

      {error && <p className="text-destructive text-sm">{error}</p>}
      {chosen === null && !error && <div className="h-16 bg-muted animate-pulse rounded" />}

      {chosen !== null && (
        <div className="space-y-4">
          <div role="radiogroup" aria-label="How long to collect orders" className="grid grid-cols-4 gap-2">
            {CHOICES.map(({ minutes, label }) => (
              <button
                key={minutes}
                type="button"
                role="radio"
                aria-checked={chosen === minutes}
                onClick={() => setChosen(minutes)}
                className={`rounded-lg border px-2 py-2 text-sm font-medium ${
                  chosen === minutes ? "bg-primary text-primary-foreground" : "text-muted-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Orders always reach the kitchen at once; this only decides how they are grouped on the prep list.
            Off means no groups, no Prep list tab and no extra bell. With a window on, the station rings
            again when a batch is sent.
          </p>
          <Button onClick={save} disabled={isPending || chosen === saved} className="w-full">
            {isPending ? "Saving..." : "Save prep list setting"}
          </Button>
        </div>
      )}
    </Card>
  );
}
